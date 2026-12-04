// Pure aggregation helpers shared by every dashboard and report use case, so all
// audiences compute identical figures (FR-025). Exact decimal addition over
// string-encoded amounts; quantities of different units are never merged (FR-003).
import type {
  CompletionOutcome,
  DonationFunnelState,
  Quantity,
} from "./funnel-state.ts";

const DECIMAL = /^(-?)(\d+)(?:\.(\d+))?$/;

/** Exact decimal addition of two string decimals. */
export function addDecimals(left: string, right: string): string {
  const a = DECIMAL.exec(left.trim());
  const b = DECIMAL.exec(right.trim());
  if (a === null || b === null) {
    throw new Error("Aggregation inputs must be decimal strings.");
  }
  const scale = Math.max(a[3]?.length ?? 0, b[3]?.length ?? 0);
  const scaled = (match: RegExpExecArray): bigint =>
    BigInt(`${match[1]}${match[2]}${(match[3] ?? "").padEnd(scale, "0")}`);
  const sum = scaled(a) + scaled(b);
  const negative = sum < 0n;
  const digits = (negative ? -sum : sum).toString().padStart(scale + 1, "0");
  const whole = digits.slice(0, digits.length - scale);
  const fraction = scale === 0 ? "" : digits.slice(digits.length - scale);
  const trimmed = fraction.replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole}${trimmed === "" ? "" : `.${trimmed}`}`;
}

export function subtractDecimals(left: string, right: string): string {
  const b = DECIMAL.exec(right.trim());
  if (b === null)
    throw new Error("Aggregation inputs must be decimal strings.");
  const negated = b[1] === "-" ? right.trim().slice(1) : `-${right.trim()}`;
  return addDecimals(left, b[2] === "0" && (b[3] ?? "") === "" ? "0" : negated);
}

export const QUANTITY_STAGES = [
  "listed",
  "reserved",
  "handedOver",
  "partnerCollected",
  "delivered",
  "recipientConfirmed",
  "verifiedCompleted",
] as const;

export type QuantityStage = (typeof QUANTITY_STAGES)[number];

export type UnitTotals = {
  readonly unitCode: string;
} & Record<QuantityStage, string>;

const stageOf = (
  state: DonationFunnelState,
  stage: QuantityStage,
): Quantity | undefined => state[`${stage}Quantity`];

/** Sums each tracked stage per unit code across the given funnel states. */
export function foldStatesByUnit(
  states: readonly DonationFunnelState[],
): UnitTotals[] {
  const byUnit = new Map<string, Record<QuantityStage, string>>();
  for (const state of states) {
    for (const stage of QUANTITY_STAGES) {
      const quantity = stageOf(state, stage);
      if (quantity === undefined) continue;
      const totals =
        byUnit.get(quantity.unitCode) ??
        (Object.fromEntries(
          QUANTITY_STAGES.map((name) => [name, "0"]),
        ) as Record<QuantityStage, string>);
      totals[stage] = addDecimals(totals[stage], quantity.amount);
      byUnit.set(quantity.unitCode, totals);
    }
  }
  return [...byUnit.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([unitCode, totals]) => ({ unitCode, ...totals }));
}

export function countOutcomes(
  states: readonly DonationFunnelState[],
): Record<CompletionOutcome, number> {
  const outcomes: Record<CompletionOutcome, number> = {
    PENDING: 0,
    COMPLETED: 0,
    UNRECONCILED: 0,
    ENDED_WITHOUT_COMPLETION: 0,
  };
  for (const state of states) outcomes[state.completionOutcome]++;
  return outcomes;
}

export interface RollupStageDelta {
  readonly unitCode: string;
  readonly stage: QuantityStage;
  readonly delta: string;
}

/**
 * The per-unit, per-stage differences between two funnel states (task 5.8). Applying
 * these deltas to the daily rollup keeps it consistent with the per-donation state,
 * including when a newer event version replaces an earlier quantity.
 */
export function rollupDeltasForTransition(
  previous: DonationFunnelState | undefined,
  next: DonationFunnelState,
): {
  readonly deltas: readonly RollupStageDelta[];
  readonly completedDelta: number;
} {
  const deltas: RollupStageDelta[] = [];
  for (const stage of QUANTITY_STAGES) {
    const before =
      previous === undefined ? undefined : stageOf(previous, stage);
    const after = stageOf(next, stage);
    if (
      before?.amount === after?.amount &&
      before?.unitCode === after?.unitCode
    ) {
      continue;
    }
    if (
      before !== undefined &&
      after !== undefined &&
      before.unitCode === after.unitCode
    ) {
      const delta = subtractDecimals(after.amount, before.amount);
      if (delta !== "0")
        deltas.push({ unitCode: after.unitCode, stage, delta });
      continue;
    }
    if (before !== undefined) {
      deltas.push({
        unitCode: before.unitCode,
        stage,
        delta: subtractDecimals("0", before.amount),
      });
    }
    if (after !== undefined) {
      deltas.push({ unitCode: after.unitCode, stage, delta: after.amount });
    }
  }
  const wasCompleted = previous?.completionOutcome === "COMPLETED" ? 1 : 0;
  const isCompleted = next.completionOutcome === "COMPLETED" ? 1 : 0;
  return { deltas, completedDelta: isCompleted - wasCompleted };
}
