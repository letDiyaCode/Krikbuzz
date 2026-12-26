import test from "node:test";
import assert from "node:assert/strict";
import { createSportScore } from "../dist/modules/sportscore/client.js";

const time = "2026-12-27T03:20:00+00:00";
const match = { time, home: "Otago Volts", away: "Canterbury Kings", competition: "Super Smash",
  url: "/cricket/match/canterbury-kings-vs-otago-volts/", status: "finished", home_score: "176/8",
  away_score: "177/3", cricket_commentary: { innings: [{ inning: 1, team: "home", overs: [
    { over: 1, runs: 4, balls: [1,0,1,1,1,0].map((runs,i) => ({ ball: i+1, runs, extra: "" })) },
  ] }] } };

function setup(details = match, failure = false) {
  const calls = [];
  let now = Date.parse("2026-12-28T05:00:00Z");
  const client = createSportScore(async (url, options) => {
    assert.ok(url.startsWith("https://sportscore.com/api/v1/"));
    assert.ok(options.headers["User-Agent"]);
    calls.push(url);
    if (url.includes("/match/")) return Response.json({ sport: "cricket", match: details });
    const date = new URL(url).searchParams.get("date");
    if (failure && !date) return new Response(null, { status: 429 });
    return Response.json({ sport: "cricket", date: date || "2026-12-28",
      matches: !date ? [{ ...match, status: "live", status_text: "1st innings (home)" }] : date === time.slice(0,10) ? [match] : [] });
  }, () => now);
  return { client, calls, advance: ms => { now += ms; } };
}

test("shared refreshes deduplicate fixtures and prefer live scores", async () => {
  const { client, calls, advance } = setup();
  const [board] = await Promise.all([client.discover(),client.discover()]);
  assert.equal(board.matches.length, 1);
  assert.equal(board.matches[0].status, "live");
  assert.equal(calls.length, 4);
  const id = board.matches[0].id;
  const card = await client.scorecard(id);
  assert.equal(card.commentary[0].team, match.home);
  assert.equal(card.commentary[0].overs[0].balls.length, 6);
  assert.deepEqual(card.innings, []);
  await client.scorecard(id);
  assert.equal(calls.length, 5);
  advance(30000);
  await client.scorecard(id);
  assert.equal(calls.length, 6);
  advance(30000);
  await client.discover();
  assert.equal(calls.length, 8);
});

test("a pairing reused on a different date cannot supply this scorecard", async () => {
  const { client } = setup({ ...match, time: "2026-12-01T03:20:00Z" });
  const board = await client.discover();
  await assert.rejects(client.scorecard(board.matches[0].id), { code: "NO_SCORECARD" });
});

test("rate limited live feed preserves fixtures and pauses detail requests", async () => {
  const { client, calls } = setup(match, true);
  const board = await client.discover();
  assert.ok(board.partial);
  assert.equal(board.matches[0].status, "finished");
  await assert.rejects(client.scorecard(board.matches[0].id), { status: 503 });
  assert.equal(calls.length, 4);
});

test("only active play from the current live feed qualifies, including multi-day games", async () => {
  const label = "End of day";
  const client = createSportScore(async url => {
    const date = new URL(url).searchParams.get("date");
    const game = { ...match, status: "live", status_text: "1st innings (away)" };
    return Response.json({ sport: "cricket", date: date || "2026-12-28",
      matches: date ? [game] : [
        { ...game, status_text: label },
        { ...game, url: "/cricket/match/a-vs-b/", status_text: "Innings break" },
        { ...game, url: "/cricket/match/c-vs-d/", time: "2026-12-28T13:30:00Z" },
        { ...game, url: "/cricket/match/e-vs-f/", result_text: "Finished" },
        { ...game, url: "/cricket/match/g-vs-h/" },
      ] });
  }, () => Date.parse("2026-12-28T05:00:00Z"));
  const board = await client.discover();
  assert.deepEqual(board.matches.filter(m => m.status === "live").map(m => m.slug), ["g-vs-h"]);
});

test("SportScore picks require current coverage and a complete, reconciled over", async () => {
  const { verifiedTotal, predictionTarget } = await import("../dist/modules/sportscore/predictions.js");
  const row = match.cricket_commentary.innings[0].overs[0];
  assert.equal(verifiedTotal(row), 4);
  assert.equal(verifiedTotal({ ...row, runs: 9 }), null);
  assert.equal(verifiedTotal({ ...row, balls: row.balls.slice(0,5) }), null);
  const data = { game: { status: "live", competition: "Super Smash", label: "1st innings (home)",
    teams: [{ name: "Otago Volts", innings: [{ runs: 4, wickets: 0, overs: "1" }] }] },
    updated: time, commentary: [{ inning: 1, team: "Otago Volts", overs: [row] }] };
  const now = Date.parse(time);
  assert.deepEqual(predictionTarget(data, now), { innings: 1, over: 2, team: "Otago Volts" });
  assert.equal(predictionTarget(data, now + 120000), null);
  assert.equal(predictionTarget({ ...data, commentary: [] }, now), null);
  data.game.status = "finished";
  assert.equal(predictionTarget(data, now), null);
});

test("innings predictions use the selected team's final score, including after a follow-on", async () => {
  const { inningsTarget, inningsResult } = await import("../dist/modules/sportscore/innings.js");
  const score = { runs: 306, wickets: 7 };
  const game = { status: "live", label: "1st innings (away)", teams: [{ name: "A" }, { name: "B", innings: [score] }] };
  const pick = { ...inningsTarget(game), choice: 1 };
  assert.deepEqual(pick, { team: "B", innings: 1, baseline: 306, choice: 1 });
  assert.equal(inningsResult(game, pick), null);
  game.status = "inactive";
  assert.equal(inningsTarget(game), null);
  assert.equal(inningsResult(game, pick), null);
  score.runs = 316;
  score.wickets = 10;
  assert.deepEqual(inningsResult(game, pick), { finalRuns: 316, points: 10 });
  score.wickets = 8;
  game.status = "live";
  game.teams[1].innings.push({ runs: 12, wickets: 1 });
  assert.equal(inningsTarget(game).innings, 2);
  assert.equal(inningsResult(game, pick).points, 10);
  score.runs = 336;
  assert.equal(inningsResult(game, pick).points, 3);
  assert.equal(inningsResult(game, { ...pick, choice: 0 }).points, 0);
  score.runs = 300;
  assert.equal(inningsResult(game, pick), null);
});
