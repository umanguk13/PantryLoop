/**
 * Policy values of reservation-service. Every field except the two list bounds is optional and has
 * no default anywhere in code: an unset value is a real state that fails only the dependent
 * operation with POLICY_NOT_CONFIGURED (A-08, FR-051, FR-064).
 */
export interface ReservationPolicyConfig {
  /** OD-01 */
  readonly deadlineGraceMinutes?: number;
  /** OD-02. Unset means the expiry scheduler does not run (FR-051). */
  readonly expiryPollIntervalMs?: number;
  /** OD-03 */
  readonly pickupWindowMinutes?: number;
  /** OD-03 */
  readonly noShowAppealWindowHours?: number;
  /** Version of the donor-consent text recorded for an approval (PRV-002). */
  readonly consentPolicyVersion?: string;
  /** Engineering value (A-08). */
  readonly listDefaultLimit: number;
  /** Engineering value (A-08). */
  readonly listMaxLimit: number;
}

/** The validated configuration fields this port reads. */
export interface ReservationPolicySource {
  readonly RESERVATION_DEADLINE_GRACE_MINUTES?: number | undefined;
  readonly RESERVATION_EXPIRY_POLL_INTERVAL_MS?: number | undefined;
  readonly RESERVATION_PICKUP_WINDOW_MINUTES?: number | undefined;
  readonly RESERVATION_NO_SHOW_APPEAL_WINDOW_HOURS?: number | undefined;
  readonly RESERVATION_CONSENT_POLICY_VERSION?: string | undefined;
  readonly RESERVATION_LIST_DEFAULT_LIMIT: number;
  readonly RESERVATION_LIST_MAX_LIMIT: number;
}

/** Environment variables that carry policy values. `.env.example` must leave them empty. */
export const RESERVATION_POLICY_ENV_VARS = [
  "RESERVATION_DEADLINE_GRACE_MINUTES",
  "RESERVATION_EXPIRY_POLL_INTERVAL_MS",
  "RESERVATION_PICKUP_WINDOW_MINUTES",
  "RESERVATION_NO_SHOW_APPEAL_WINDOW_HOURS",
  "RESERVATION_CONSENT_POLICY_VERSION",
] as const;

/** Build the policy view of a validated configuration. Unset values stay undefined. */
export const toReservationPolicyConfig = (
  source: ReservationPolicySource,
): ReservationPolicyConfig => ({
  ...(source.RESERVATION_DEADLINE_GRACE_MINUTES !== undefined && {
    deadlineGraceMinutes: source.RESERVATION_DEADLINE_GRACE_MINUTES,
  }),
  ...(source.RESERVATION_EXPIRY_POLL_INTERVAL_MS !== undefined && {
    expiryPollIntervalMs: source.RESERVATION_EXPIRY_POLL_INTERVAL_MS,
  }),
  ...(source.RESERVATION_PICKUP_WINDOW_MINUTES !== undefined && {
    pickupWindowMinutes: source.RESERVATION_PICKUP_WINDOW_MINUTES,
  }),
  ...(source.RESERVATION_NO_SHOW_APPEAL_WINDOW_HOURS !== undefined && {
    noShowAppealWindowHours: source.RESERVATION_NO_SHOW_APPEAL_WINDOW_HOURS,
  }),
  ...(source.RESERVATION_CONSENT_POLICY_VERSION !== undefined && {
    consentPolicyVersion: source.RESERVATION_CONSENT_POLICY_VERSION,
  }),
  listDefaultLimit: source.RESERVATION_LIST_DEFAULT_LIMIT,
  listMaxLimit: source.RESERVATION_LIST_MAX_LIMIT,
});
