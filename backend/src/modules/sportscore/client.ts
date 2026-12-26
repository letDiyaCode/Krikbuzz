import { z } from "zod";
import { ApiError } from "../../errors/ApiError.js";

const text = z.string().nullish();
const number = z.number().nullish();
const overs = z.union([z.string(), z.number()]).nullish();
const innings = z.array(z.object({
  runs: number, wickets: number, overs, super_over: z.boolean().optional(),
})).nullish();
const fixture = z.object({
  home: z.string(), away: z.string(), competition: z.string(), country: text,
  time: z.iso.datetime({ offset: true }), url: z.string().regex(/^\/cricket\/match\/[a-z0-9-]+\/$/),
  status: z.string(), status_text: text, result_text: text,
  home_score_text: text, away_score_text: text, home_score: text, away_score: text,
  home_innings: innings, away_innings: innings,
}).transform(m => ({
  // A slug identifies a pairing, not a particular game.
  id: m.url.split("/")[3] + "-" + Date.parse(m.time),
  slug: m.url.split("/")[3], time: m.time, competition: m.competition, country: m.country,
  status: m.status, label: m.status_text, result: m.result_text,
  teams: [
    { name: m.home, score: m.home_score_text || m.home_score, innings: m.home_innings },
    { name: m.away, score: m.away_score_text || m.away_score, innings: m.away_innings },
  ],
}));
type Fixture = z.output<typeof fixture>;
const list = z.object({ sport: z.literal("cricket"), date: z.string(), matches: z.array(z.unknown()) });
const card = z.object({ innings: z.array(z.object({
  inning: z.number(), batting_runs: number, extras: number,
  batting: z.array(z.object({ name: z.string(), runs: number, balls: number, dismissal: text })).nullish(),
  bowling: z.array(z.object({ name: z.string(), overs, runs: number, wickets: number })).nullish(),
})) });
const deliveries = z.object({ innings: z.array(z.object({
  inning: z.number(), team: z.enum(["home", "away"]),
  overs: z.array(z.object({
    over: z.number(), runs: z.number(),
    balls: z.array(z.object({ ball: z.number(), runs: z.number(), extra: text })).min(1),
  })).min(1),
})).min(1) });
const detail = z.object({
  sport: z.literal("cricket"), updated: text,
  match: z.object({ venue: text, venue_city: text, scorecard: z.unknown().optional(), cricket_commentary: z.unknown().optional() }).passthrough(),
});

const unavailable = () => new ApiError(503, "SPORTSCORE_UNAVAILABLE", "SportScore data is temporarily unavailable.");
export function createSportScore(fetcher = fetch, clock = Date.now) {
  const cache = new Map<string, { until: number; data: Promise<unknown> }>();
  let credits = 12;
  let last = clock();
  let paused = 0;
  function read(path: string, ttl: number, isDetail = false) {
    const now = clock();
    for (const [key, item] of cache) if (item.until <= now) cache.delete(key);
    const hit = cache.get(path);
    if (hit) return hit.data;
    // One credit per 10 seconds, with a short burst and four slots for discovery.
    credits = Math.min(12, credits + Math.max(0, now - last) / 10000);
    last = now;
    if (now < paused || credits < (isDetail ? 5 : 1)) throw unavailable();
    credits--;
    const data = fetcher("https://sportscore.com/api/v1/" + path, {
      headers: { "User-Agent": "KrikbuzzLive/1.0" }, redirect: "error", signal: AbortSignal.timeout(8000),
    }).then(response => {
      if (response.status === 429) {
        const retry = response.headers.get("retry-after");
        paused = clock() + Math.max(60_000, Number(retry) * 1000 || Date.parse(retry ?? "") - clock() || 0);
      }
      if (!response.ok) throw unavailable();
      return response.json();
    }).catch(() => { throw unavailable(); });
    cache.set(path, { until: now + ttl, data });
    return data;
  }

  async function discover() {
    const now = clock();
    const dates = [0, -1, 1].map(offset => new Date(now + offset * 86400000).toISOString().slice(0, 10));
    const pages = await Promise.allSettled([...dates, null].map(async date => {
      const path = date ? "fixtures/?sport=cricket&date=" + date : "cricket/live/";
      const page = list.parse(await read(path, !date || date === dates[0] ? 60000 : 300000));
      if (date && page.date !== date) throw unavailable();
      return page.matches;
    }));
    if (pages.every(p => p.status === "rejected")) throw unavailable();
    const matches = new Map<string, Fixture>();
    let partial = false;
    for (const [index, page] of pages.entries()) {
      if (page.status === "rejected") { partial = true; continue; }
      for (const row of page.value) {
        const parsed = fixture.safeParse(row);
        if (!parsed.success) { partial = true; continue; }
        const game = parsed.data;
        // Multi-day games remain "live" overnight. Dated fixtures can also lag the live list.
        if (game.status === "live") {
          const label = game.label?.trim() ?? "";
          const playing = /^(?:(?:[1-4](?:st|nd|rd|th) )?innings?(?: \((?:home|away)\))?|live|in play|in progress|super over)$/i.test(label);
          if (index !== dates.length || Date.parse(game.time) > now || game.result?.trim() || !playing) {
            game.status = "inactive";
          }
        }
        matches.set(game.id, game);
      }
    }
    const rank = (m: Fixture) => m.status === "live" ? 0 : m.status === "upcoming" ? 1 : 2;
    return { partial, matches: [...matches.values()].sort((a,b) => rank(a) - rank(b) ||
      (rank(a) === 2 ? -1 : 1) * (Date.parse(a.time) - Date.parse(b.time))) };
  }

  async function scorecard(id: string) {
    const game = (await discover()).matches.find(m => m.id === id);
    if (!game) throw unavailable();
    const parsed = detail.safeParse(await read("match/?sport=cricket&slug=" + game.slug,
      game.status === "live" ? 30000 : 300000, true));
    if (!parsed.success) throw unavailable();
    const { match, updated } = parsed.data;
    const summary = fixture.safeParse(match);
    if (!summary.success || summary.data.id !== id) {
      throw new ApiError(404, "NO_SCORECARD", "SportScore has no matching details for this fixture.");
    }
    // The detail endpoint also calls overnight fixtures live.
    if (summary.data.status === "live" && game.status !== "live") summary.data.status = "inactive";
    const stats = card.safeParse(match.scorecard);
    const feed = deliveries.safeParse(match.cricket_commentary);
    const commentary = feed.success ? feed.data.innings.map(row => ({
      inning: row.inning, team: summary.data.teams[row.team === "home" ? 0 : 1].name,
      overs: row.overs,
    })) : [];
    return { game: summary.data, commentary, updated, venue: match.venue, city: match.venue_city,
      innings: stats.success ? stats.data.innings : [] };
  }
  return { discover, scorecard };
}
