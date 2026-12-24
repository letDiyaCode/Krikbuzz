import { getPrisma } from "../database/prisma.js";
import { formatBallEvent } from "./ballEvents.js";

const PAGE_SIZE = 100;

export async function* readBallHistory(matchId: string, since: number, lastSeq: number) {
  if (since >= lastSeq) return;
  const db = getPrisma();
  // Only the first requested innings may need earlier rows for its running score.
  const first = await db.ball.findUniqueOrThrow({
    where: { matchId_seq: { matchId, seq: since + 1 } },
    select: { inningsId: true },
  });
  const opening = await db.ball.findFirstOrThrow({
    where: { inningsId: first.inningsId },
    orderBy: [{ over: "asc" }, { deliveryInOver: "asc" }],
    select: { seq: true },
  });

  let cursor = opening.seq - 1;
  let inningsId: string | undefined;
  let score = { runs: 0, wickets: 0, legalBalls: 0 };
  while (cursor < lastSeq) {
    const page = await db.ball.findMany({
      where: { matchId, seq: { gt: cursor, lte: lastSeq } },
      orderBy: { seq: "asc" },
      take: PAGE_SIZE,
      include: { commentary: { select: { text: true } }, innings: { select: { number: true, cycle: true } } },
    });
    if (!page.length) throw new Error("Incomplete delivery history");
    for (const { innings, commentary, ...ball } of page) {
      if (ball.seq !== cursor + 1) throw new Error("Gap in delivery history");
      cursor = ball.seq;
      if (inningsId !== ball.inningsId) {
        inningsId = ball.inningsId;
        score = { runs: 0, wickets: 0, legalBalls: 0 };
      }
      score.runs += ball.totalRuns;
      score.wickets += Number(ball.dismissal !== null);
      score.legalBalls += Number(ball.legal);
      if (cursor > since) {
        yield { ...formatBallEvent(ball, innings, score, ball.totalRuns - ball.byes - ball.legByes),
          commentary: commentary?.text ?? null };
      }
    }
  }
}
