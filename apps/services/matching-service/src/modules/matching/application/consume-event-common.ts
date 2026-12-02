/**
 * Shared types of the event-consumption use cases (tasks 7.1, 7.2).
 *
 * Every use case follows one order (EVT-002, EVT-003, FR-005, FR-006):
 *   1. validate the payload against its registered schema, before any database access (a failure throws
 *      `EventSchemaInvalidError`, which the consumer dead-letters without retry);
 *   2. in one transaction: claim the inbox row, lock and read the projection row, merge, write, audit.
 * A failure in step 2 rolls back the inbox row with everything else, so a redelivery retries cleanly.
 */
export type ConsumeOutcome =
  /** The event's version was newer and the projection row was written. */
  | { readonly outcome: "APPLIED"; readonly aggregateVersion: number }
  /** The stored row already had this version or a higher one (FR-003, FR-004). Nothing changed. */
  | { readonly outcome: "STALE"; readonly aggregateVersion: number }
  /** `(eventId, consumer)` was already in the inbox (FR-005). Nothing changed. */
  | { readonly outcome: "DUPLICATE" }
  /**
   * The event cannot be applied without data it does not carry: no stored row to patch, or the changed
   * content is not in the event. Nothing changed. The rebuild (task 8.2) supplies the missing data.
   */
  | {
      readonly outcome: "NEEDS_SNAPSHOT";
      readonly reason: "NO_BASE_ROW" | "CONTENT_NOT_IN_EVENT";
      readonly aggregateVersion: number;
    };

/** An outcome that left the inbox row claimed, so it is audited. */
export type ProjectionOutcome = Exclude<
  ConsumeOutcome,
  { readonly outcome: "DUPLICATE" }
>;

/** Actor written to the audit trail for projection changes made by event consumption. */
export const EVENT_CONSUMER_ACTOR = "system:matching-event-consumer";

/** Raised for a failure that a retry cannot fix. The consumer dead-letters the message without retrying. */
export class NonRetryableEventError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "NonRetryableEventError";
    this.code = code;
  }
}

/** Raised when an event payload does not match its registered JSON Schema (FR-006, EVT-002). */
export class EventSchemaInvalidError extends NonRetryableEventError {
  readonly eventType: string;
  /** Validator messages: JSON pointers and rules only, never payload values. */
  readonly issues: readonly string[];
  constructor(eventType: string, issues: readonly string[]) {
    super("EVENT_SCHEMA_INVALID", `Event payload of ${eventType} is invalid`);
    this.name = "EventSchemaInvalidError";
    this.eventType = eventType;
    this.issues = issues;
  }
}
