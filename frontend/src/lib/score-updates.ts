import type { Details } from "./use-sportscore";

type Point = {
  time: number; team: string; innings: number; superOver: boolean;
  runs: number; wickets: number; balls: number;
};
type History = { id: string; seen: number; points: Point[] };
export type CentreData = Details & { points?: Point[] };
const key = "krikbuzz:sportscore:snapshots:v1";

function valid(point: Point) {
  return point && typeof point.team === "string" && typeof point.superOver === "boolean" &&
    [point.time, point.innings, point.runs, point.wickets, point.balls].every(n => Number.isSafeInteger(n) && n >= 0) &&
    point.wickets <= 10 && point.innings > 0;
}

function readHistory(): History[] {
  try {
    const values = JSON.parse(localStorage.getItem(key) ?? "[]");
    return values.filter((item: History) => item && typeof item.id === "string" &&
      Number.isSafeInteger(item.seen) && Array.isArray(item.points) && item.points.every(valid));
  } catch { return []; }
}

function sameInnings(a: Point, b: Point) {
  return a.team === b.team && a.innings === b.innings && a.superOver === b.superOver;
}

// One tracker per mounted centre. Keep public score fields only, never an API response.
export function createTracker() {
  let memory: History | undefined;
  let latest: CentreData | undefined;
  return (data: CentreData): CentreData => {
    const { game } = data;
    if (game.status !== "live") return data;
    const time = data.updated ? Date.parse(data.updated) : Date.now();
    if (!Number.isFinite(time)) return data;
    if (memory?.id === game.id && time < memory.seen && latest) return latest;

    const saved = readHistory();
    const disk = saved.find(item => item.id === game.id);
    const previous = memory?.id === game.id && memory.seen >= (disk?.seen ?? 0) ? memory : disk;
    if (previous && previous.seen > time) return data;

    const side = game.label?.match(/\((home|away)\)/i)?.[1].toLowerCase();
    const team = side && game.teams[side === "home" ? 0 : 1];
    if (!team || !team.innings?.length) return data;
    const row = team.innings.at(-1)!;
    if (row.runs == null || row.wickets == null || !/^\d+(\.[0-5])?$/.test(String(row.overs))) return data;
    const [overs, part = 0] = String(row.overs).split(".").map(Number);
    const point = { time, team: team.name, innings: team.innings.length, superOver: !!row.super_over,
      runs: row.runs, wickets: row.wickets, balls: overs * 6 + part };
    if (!valid(point)) return data;
    const prior = previous?.points ?? [];
    const last = prior[0];
    const changed = !last || !sameInnings(last, point) || last.balls !== point.balls ||
      last.runs !== point.runs || last.wickets !== point.wickets;
    const points = changed && time !== last?.time ? [point, ...prior].slice(0, 200) : prior;
    memory = { id: game.id, seen: time, points };
    latest = { ...data, points };
    try {
      localStorage.setItem(key, JSON.stringify([memory, ...saved.filter(item => item.id !== game.id)].slice(0, 8)));
    } catch { /* Continue tracking in memory when storage is unavailable. */ }
    return latest;
  };
}

export function scoreUpdates(points: Point[]) {
  return points.map((point, index) => {
    const prior = points[index + 1];
    const position = Math.floor(point.balls / 6) + "." + point.balls % 6;
    const score = point.runs + "/" + point.wickets;
    let text = "Score at first observation";
    let marker = "–";
    if (prior && !sameInnings(prior, point)) text = "First update for this innings";
    else if (prior) {
      const runs = point.runs - prior.runs;
      const wickets = point.wickets - prior.wickets;
      const balls = point.balls - prior.balls;
      if (runs < 0 || wickets < 0 || balls < 0) text = "Revised score";
      else {
        marker = wickets ? wickets + "W" : "+" + runs;
        const changes = [];
        if (runs || !wickets) changes.push(runs === 0 ? "No runs added" : runs === 1 ? "1 run added" : runs + " runs added");
        if (wickets) changes.push(wickets === 1 ? "1 wicket fell" : wickets + " wickets fell");
        text = changes.join(", ") + (balls === 0 ? " · legal ball count unchanged" :
          balls === 1 ? " · 1 legal ball" : " · " + balls + " legal balls");
      }
    }
    return { ...point, position, score, marker, text, seq: point.time,
      commentary: point.team + ". " + text.replace(" · ", ". ") + ". " + point.runs + " for " + point.wickets + "." };
  });
}
