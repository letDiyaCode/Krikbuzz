import { isValidDelivery } from "./rules.js";
import type { DeliveryOutcome, DismissalType, ExtraType } from "./types.js";

type Players = Pick<DeliveryOutcome, "strikerId" | "nonStrikerId" | "bowlerId">;
type OutcomeChoice = Partial<Pick<DeliveryOutcome, ExtraType | "batRuns">> & {
  weight: number;
  dismissal?: DismissalType;
  nonStrikerOut?: boolean;
};

// Relative weights for a T20-style demo. Each row describes one complete event.
const choices: readonly OutcomeChoice[] = [
  { weight: 3000, batRuns: 0 },
  { weight: 3500, batRuns: 1 },
  { weight: 800, batRuns: 2 },
  { weight: 50, batRuns: 3 },
  { weight: 1100, batRuns: 4 },
  { weight: 500, batRuns: 6 },

  { weight: 280, wides: 1 },
  { weight: 20, wides: 2 },
  { weight: 55, noBalls: 1 },
  { weight: 25, noBalls: 1, batRuns: 1 },
  { weight: 15, noBalls: 1, batRuns: 4 },
  { weight: 5, noBalls: 1, byes: 1 },
  { weight: 40, byes: 1 },
  { weight: 10, byes: 2 },
  { weight: 90, legByes: 1 },
  { weight: 10, legByes: 2 },

  { weight: 280, dismissal: "CAUGHT" },
  { weight: 100, dismissal: "BOWLED" },
  { weight: 50, dismissal: "LBW" },
  { weight: 20, dismissal: "RUN_OUT" },
  { weight: 20, dismissal: "RUN_OUT", nonStrikerOut: true },
  { weight: 25, dismissal: "STUMPED" },
  { weight: 5, dismissal: "HIT_WICKET" },
];

const totalWeight = choices.reduce((sum, choice) => sum + choice.weight, 0);

export function generateDelivery(
  { strikerId, nonStrikerId, bowlerId }: Players,
  random: () => number = Math.random,
): DeliveryOutcome {
  const sample = random();
  if (!(sample >= 0 && sample < 1) || !Number.isFinite(sample)) {
    throw new RangeError("Random source must return a number in [0, 1)");
  }

  let ticket = sample * totalWeight;
  for (const choice of choices) {
    if (ticket >= choice.weight) {
      ticket -= choice.weight;
      continue;
    }

    const outcome: DeliveryOutcome = {
      strikerId, nonStrikerId, bowlerId,
      batRuns: choice.batRuns ?? 0,
      wides: choice.wides ?? 0,
      noBalls: choice.noBalls ?? 0,
      byes: choice.byes ?? 0,
      legByes: choice.legByes ?? 0,
      ...(choice.dismissal
        ? { dismissal: choice.dismissal, dismissedPlayerId: choice.nonStrikerOut ? nonStrikerId : strikerId }
        : { dismissal: null, dismissedPlayerId: null }),
    };

    if (!isValidDelivery(outcome)) throw new Error("Invalid players or delivery configuration");
    return outcome;
  }
  throw new Error("No delivery outcome configured");
}
