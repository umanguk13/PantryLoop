/**
 * No-show appeal status machine (FR-062, FR-063).
 * PENDING -> APPEALED -> UPHELD | OVERTURNED. Pure: no I/O, no framework or ORM imports.
 * Resolution never touches reservation.status; that is outside this machine.
 */

export const NO_SHOW_APPEAL_STATUSES = [
  "PENDING",
  "APPEALED",
  "UPHELD",
  "OVERTURNED",
] as const;
export type NoShowAppealStatus = (typeof NO_SHOW_APPEAL_STATUSES)[number];

export const NO_SHOW_APPEAL_ACTIONS = [
  "submitAppeal",
  "uphold",
  "overturn",
] as const;
export type NoShowAppealAction = (typeof NO_SHOW_APPEAL_ACTIONS)[number];

/** Returned (not thrown) for an illegal transition so callers map it to INVALID_STATE_TRANSITION. */
export interface AppealInvalidTransition {
  readonly invalid: true;
  readonly from: NoShowAppealStatus;
  readonly action: NoShowAppealAction;
}

const TRANSITIONS: Readonly<
  Record<
    NoShowAppealStatus,
    Readonly<Partial<Record<NoShowAppealAction, NoShowAppealStatus>>>
  >
> = {
  PENDING: { submitAppeal: "APPEALED" },
  APPEALED: { uphold: "UPHELD", overturn: "OVERTURNED" },
  UPHELD: {},
  OVERTURNED: {},
};

export function isAppealInvalidTransition(
  result: NoShowAppealStatus | AppealInvalidTransition,
): result is AppealInvalidTransition {
  return typeof result === "object";
}

export function nextAppealStatus(
  current: NoShowAppealStatus,
  action: NoShowAppealAction,
): NoShowAppealStatus | AppealInvalidTransition {
  const next = TRANSITIONS[current][action];
  return next ?? { invalid: true, from: current, action };
}
