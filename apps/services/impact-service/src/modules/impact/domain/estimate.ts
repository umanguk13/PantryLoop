// Estimate computation (task 2.14, FR-040 to FR-042). An Estimate exists only when a
// Product Owner-approved Estimation_Assumption is supplied; this function never
// guesses a factor and always labels its result as an estimate. Exact decimal
// arithmetic over string-encoded decimals: no floating point. Pure, no I/O.
import type { Quantity } from "./funnel-state.ts";

export interface EstimationAssumption {
  readonly id: string;
  readonly version: number;
  readonly estimateType: string;
  /** Decimal as string, e.g. "0.5" kilograms-per-meal. */
  readonly factor: string;
  readonly sourceCitation: string;
  readonly effectiveFrom: string;
  readonly effectiveTo?: string;
}

export interface Estimate {
  readonly value: string;
  readonly estimateType: string;
  readonly assumptionId: string;
  readonly assumptionVersion: number;
  readonly isEstimate: true;
}

const DECIMAL = /^(-?)(\d+)(?:\.(\d+))?$/;

/** Exact decimal multiplication of two string decimals. */
export function multiplyDecimals(left: string, right: string): string {
  const a = DECIMAL.exec(left.trim());
  const b = DECIMAL.exec(right.trim());
  if (a === null || b === null) {
    throw new Error("Estimate inputs must be decimal strings.");
  }
  const scaleA = a[3]?.length ?? 0;
  const scaleB = b[3]?.length ?? 0;
  const intA = BigInt(`${a[1]}${a[2]}${a[3] ?? ""}`);
  const intB = BigInt(`${b[1]}${b[2]}${b[3] ?? ""}`);
  const product = intA * intB;
  const scale = scaleA + scaleB;
  const negative = product < 0n;
  const digits = (negative ? -product : product)
    .toString()
    .padStart(scale + 1, "0");
  const whole = digits.slice(0, digits.length - scale);
  const fraction = scale === 0 ? "" : digits.slice(digits.length - scale);
  const trimmed = fraction.replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole}${trimmed === "" ? "" : `.${trimmed}`}`;
}

/**
 * Returns a labelled Estimate only when an assumption is supplied; otherwise
 * undefined — never a guessed value (FR-040, FR-041, FR-042). Effective-date
 * selection happens at the repository lookup that supplies the assumption.
 */
export function computeEstimate(
  quantity: Quantity,
  assumption: EstimationAssumption | undefined,
): Estimate | undefined {
  if (assumption === undefined) return undefined;
  return {
    value: multiplyDecimals(quantity.amount, assumption.factor),
    estimateType: assumption.estimateType,
    assumptionId: assumption.id,
    assumptionVersion: assumption.version,
    isEstimate: true,
  };
}
