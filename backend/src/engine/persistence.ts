import { settlePredictions } from "../modules/predictions/settlement.js";
import { publishBall, toBallEvent } from "./ballEvents.js";
import { getPrisma } from "../database/prisma.js";
import type { Ball, Prisma } from "../generated/prisma/client.js";
import { generateDelivery } from "./generator.js";
import { advanceMatch, startMatch, startNextCycle, type GameState } from "./state.js";
import type { DeliveryOutcome } from "./types.js";

type Transaction = Prisma.TransactionClient;
type DeliverySource = (players: NonNullable<GameState["players"]>) => {
  outcome: DeliveryOutcome;
  crossedOnRunOut?: boolean;
};

function consistent(condition: boolean) {
  if (!condition) throw new Error("Match snapshot disagrees with delivery history");
}

function replay(state: GameState, row: Ball) {
  const { strikerId, nonStrikerId, bowlerId, batRuns, wides, noBalls, byes, legByes,
    dismissal, dismissedPlayerId, crossedOnRunOut } = row;
  // The storage enum includes additional dismissals. advanceMatch validates the
  // supported subset and the dismissed player before applying this outcome.
  const outcome = { strikerId, nonStrikerId, bowlerId, batRuns, wides, noBalls,
    byes, legByes, dismissal, dismissedPlayerId } as DeliveryOutcome;
  const event = advanceMatch(state, outcome, { crossedOnRunOut });
  const delivery = event.scored.delivery;
  consistent(row.over === event.over && row.deliveryInOver === event.deliveryInOver &&
    row.totalRuns === delivery.totalRuns && row.legal === delivery.legal &&
    row.dismissal === delivery.dismissal && (!crossedOnRunOut || dismissal === "RUN_OUT"));
  return event;
}

async function restore(tx: Transaction, matchId: string) {
  const match = await tx.match.findUniqueOrThrow({
    where: { id: matchId },
    select: {
      id: true, homeTeamId: true, awayTeamId: true, status: true, currentCycle: true,
      currentInnings: true, oversLimit: true, lastSeq: true,
    },
  });
  const innings = await tx.innings.findMany({
    where: { matchId, cycle: match.currentCycle },
    orderBy: { number: "asc" },
    include: { balls: { orderBy: { seq: "asc" } } },
  });
  const latest = await tx.ball.findFirst({
    where: { matchId }, orderBy: { seq: "desc" }, select: { seq: true },
  });
  consistent((latest?.seq ?? 0) === match.lastSeq && innings.length === match.currentInnings);
  let state = startMatch({ ...match, status: "LIVE", currentInnings: 1 });
  let seq = match.lastSeq - innings.reduce((count, row) => count + row.balls.length, 0);
  consistent(match.currentCycle === 1 ? seq === 0 : seq > 0);
  for (const row of innings) {
    const opening = state.innings;
    consistent(row.number === opening.number && row.battingTeamId === opening.battingTeamId &&
      row.bowlingTeamId === opening.bowlingTeamId);
    let snapshot = opening;
    for (const ball of row.balls) {
      seq++;
      consistent(ball.seq === seq && state.innings.number === row.number);
      const event = replay(state, ball);
      state = event.next;
      snapshot = event.completedInnings ?? state.innings;
    }
    consistent(snapshot.runs === row.runs && snapshot.wickets === row.wickets &&
      snapshot.legalBalls === row.legalBalls && snapshot.status === row.status);
  }
  consistent(state.match.currentInnings === match.currentInnings && state.match.status === match.status);
  return { state, inningsId: innings[innings.length - 1].id };
}

export function loadMatchState(matchId: string): Promise<GameState> {
  return getPrisma().$transaction(async tx => (await restore(tx, matchId)).state,
    { isolationLevel: "RepeatableRead" });
}

// The database lock orders commits. Queue through publication as well, since
// different database connections can acknowledge those commits out of order.
const pending = new Map<string, Promise<void>>();

export async function persistDelivery(matchId: string, source?: DeliverySource) {
  const write = (pending.get(matchId) ?? Promise.resolve()).then(async () => {
    const result = await commitDelivery(matchId, source);
    publishBall(toBallEvent(result));
    return result;
  });
  const done = write.then(() => {}, () => {});
  pending.set(matchId, done);
  try {
    return await write;
  } finally {
    if (pending.get(matchId) === done) pending.delete(matchId);
  }
}

function commitDelivery(
  matchId: string,
  source: DeliverySource = players => ({ outcome: generateDelivery(players) }),
) {
  return getPrisma().$transaction(async tx => {
    // Serialize all writers for this match before reading the sequence or generating.
    await tx.$queryRaw`SELECT id FROM "Match" WHERE id = ${matchId} FOR UPDATE`;
    let { state, inningsId } = await restore(tx, matchId);
    if (state.match.status === "COMPLETED") {
      state = startNextCycle(state);
      // Activate the opening innings reserved by early picks without changing its ID.
      const opening = await tx.innings.upsert({
        where: { matchId_cycle_number: { matchId, cycle: state.match.currentCycle, number: 1 } },
        create: state.innings,
        update: { status: "IN_PROGRESS" },
        select: { id: true },
      });
      inningsId = opening.id;
    }
    if (!state.players) throw new Error("No active players");
    const { outcome, crossedOnRunOut = false } = source(state.players);
    const event = advanceMatch(state, outcome, { crossedOnRunOut });
    const { bowlerRuns: _bowlerRuns, ...delivery } = event.scored.delivery;
    const seq = state.match.lastSeq + 1;
    const ball = await tx.ball.create({
      data: {
        ...delivery, matchId, inningsId, seq, over: event.over, deliveryInOver: event.deliveryInOver,
        crossedOnRunOut: delivery.dismissal === "RUN_OUT" && crossedOnRunOut,
      },
    });
    await tx.commentary.create({ data: { ballId: ball.id } });
    // Settle against the innings that received this ball, even when a chase opens.
    if (event.scored.overCompleted || event.completedInnings) {
      await settlePredictions(tx, ball, event.scored.overCompleted, !!event.completedInnings);
    }
    await tx.innings.update({
      where: { id: inningsId },
      data: {
        ...event.scored.score, status: event.completedInnings ? "COMPLETED" : "IN_PROGRESS",
        ...(event.completedInnings && { summary: { create: {} } }),
      },
    });
    const next = event.next;
    if (next.innings.number !== state.innings.number) {
      await tx.innings.create({ data: next.innings });
    }
    const { status, currentCycle, currentInnings } = next.match;
    await tx.match.update({
      where: { id: matchId }, data: { status, currentCycle, currentInnings, lastSeq: seq },
    });
    return { ...event, ball, next: { ...next, match: { ...next.match, lastSeq: seq } } };
  }, { isolationLevel: "ReadCommitted" });
}
