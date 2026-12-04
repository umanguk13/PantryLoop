/** Structural decimal port; persistence supplies its decimal implementation. */
export interface Decimal {
  comparedTo(value: string | number): number;
  isFinite(): boolean;
  toString(): string;
}

export interface QuantityLedger {
  readonly reservedQuantity: Decimal;
  readonly handedOverQuantity: Decimal | null;
  readonly partnerCollectedQuantity: Decimal | null;
  readonly deliveredQuantity: Decimal | null;
  readonly recipientReceivedQuantity: Decimal | null;
  readonly verifiedCompletedQuantity: Decimal | null;
  readonly unitCode: string;
}

export function checkQuantityBound(
  declared: Decimal,
  bound: Decimal,
): "OK" | "QUANTITY_OUT_OF_RANGE" {
  return declared.isFinite() &&
    bound.isFinite() &&
    declared.comparedTo(0) > 0 &&
    declared.comparedTo(bound.toString()) <= 0
    ? "OK"
    : "QUANTITY_OUT_OF_RANGE";
}

export function requiresReconciliationReason(
  declared: Decimal,
  previousStage: Decimal,
): boolean {
  return declared.comparedTo(previousStage.toString()) !== 0;
}
