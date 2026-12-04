/**
 * Result value returned by the status machines when a transition is not allowed.
 * Maps to HTTP 409 `INVALID_STATE_TRANSITION` at the presentation layer.
 * Pure domain type: no framework or ORM imports.
 */
export interface InvalidTransition {
  readonly kind: "InvalidTransition";
  readonly code: "INVALID_STATE_TRANSITION";
  readonly from: string;
  readonly action: string;
}

export function invalidTransition(
  from: string,
  action: string,
): InvalidTransition {
  return {
    kind: "InvalidTransition",
    code: "INVALID_STATE_TRANSITION",
    from,
    action,
  };
}

export function isInvalidTransition(
  value: unknown,
): value is InvalidTransition {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { kind?: unknown }).kind === "InvalidTransition"
  );
}
