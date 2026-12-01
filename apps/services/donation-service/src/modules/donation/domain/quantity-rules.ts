/**
 * Quantity rules (FR-023 to FR-025). Pure: no framework or ORM imports.
 */

export interface QuantityIssue {
  readonly field: "quantity" | "unitCode";
  readonly code: "REQUIRED" | "NOT_FINITE" | "NOT_POSITIVE";
}

export interface QuantityInput {
  readonly quantity: unknown;
  readonly unitCode: unknown;
}

export type QuantityValidation =
  | { readonly ok: true; readonly quantity: number; readonly unitCode: string }
  | { readonly ok: false; readonly issues: readonly QuantityIssue[] };

/** FR-023: accept only a finite number > 0 with a non-blank unit code. */
export function validateQuantity(input: QuantityInput): QuantityValidation {
  const issues: QuantityIssue[] = [];
  const { quantity, unitCode } = input;

  if (typeof quantity !== "number") {
    issues.push({ field: "quantity", code: "REQUIRED" });
  } else if (!Number.isFinite(quantity)) {
    issues.push({ field: "quantity", code: "NOT_FINITE" });
  } else if (quantity <= 0) {
    issues.push({ field: "quantity", code: "NOT_POSITIVE" });
  }

  if (typeof unitCode !== "string" || unitCode.trim().length === 0) {
    issues.push({ field: "unitCode", code: "REQUIRED" });
  }

  if (issues.length > 0) {
    return { ok: false, issues };
  }
  return {
    ok: true,
    quantity: quantity as number,
    unitCode: unitCode as string,
  };
}

export interface QuantityValue {
  readonly quantity: number;
  readonly unitCode: string;
}

export interface QuantityState {
  readonly original: QuantityValue | null;
  readonly current: QuantityValue | null;
}

export type QuantityHistoryEntry =
  | {
      readonly kind: "ORIGINAL_DECLARED";
      readonly previous: null;
      readonly next: QuantityValue;
    }
  | {
      readonly kind: "CHANGED";
      readonly previous: QuantityValue;
      readonly next: QuantityValue;
    };

export interface QuantityChange {
  readonly state: QuantityState;
  /** Entry to append to Quantity_History, or null when nothing changed. */
  readonly historyEntry: QuantityHistoryEntry | null;
}

function sameQuantity(a: QuantityValue, b: QuantityValue): boolean {
  return a.quantity === b.quantity && a.unitCode === b.unitCode;
}

/**
 * FR-024: record the Original_Quantity at first publication only. If an original
 * already exists it is returned unchanged and no history entry is produced.
 */
export function declareOriginalQuantity(
  state: QuantityState,
  confirmed: QuantityValue,
): QuantityChange {
  if (state.original !== null) {
    return { state, historyEntry: null };
  }
  const value: QuantityValue = {
    quantity: confirmed.quantity,
    unitCode: confirmed.unitCode,
  };
  return {
    state: { original: value, current: value },
    historyEntry: { kind: "ORIGINAL_DECLARED", previous: null, next: value },
  };
}

/**
 * FR-024/FR-025: change only the Current_Quantity. The original is never touched.
 * A no-op change returns the same state and no history entry.
 */
export function changeCurrentQuantity(
  state: QuantityState,
  next: QuantityValue,
): QuantityChange {
  const nextValue: QuantityValue = {
    quantity: next.quantity,
    unitCode: next.unitCode,
  };
  if (state.current !== null && sameQuantity(state.current, nextValue)) {
    return { state, historyEntry: null };
  }
  return {
    state: { original: state.original, current: nextValue },
    historyEntry:
      state.current === null
        ? null
        : { kind: "CHANGED", previous: state.current, next: nextValue },
  };
}
