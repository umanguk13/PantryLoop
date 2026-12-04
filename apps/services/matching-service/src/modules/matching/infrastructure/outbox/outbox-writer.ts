import {
  AppError,
  CORRELATION_ID_AMQP_HEADER,
  generateCorrelationId,
  getCorrelationId,
  isValidCorrelationId,
  assertValidEvent,
} from "@pantryloop/backend-common";
import type { EventEnvelope } from "@pantryloop/contracts";
import type {
  OutboxWriterPort,
  SqlTransaction,
} from "../prisma/unit-of-work.ts";

/**
 * Transactional outbox writer (EVT-001, EVT-004, EVT-006). It runs on the unit-of-work transaction, so the
 * row commits or rolls back with the state change. The PL-000 relay publishes it after commit.
 *
 * The whole envelope is stored in the `payload` column, so the relay can republish it unchanged.
 */

export type PayloadSchemaResult =
  | { readonly valid: true }
  | { readonly valid: false; readonly errors: readonly string[] };

/** Validates one event payload against its JSON Schema (`libs/contracts/events/<EventType>.v<n>.schema.json`). */
export type PayloadValidator = (payload: unknown) => PayloadSchemaResult;

/** Looks up the payload validator for an event type and schema version. Undefined when no schema exists yet. */
export interface PayloadSchemaRegistry {
  validatorFor(
    eventType: string,
    schemaVersion: number,
  ): PayloadValidator | undefined;
}

export const EVENT_PAYLOAD_INVALID_CODE = "EVENT_PAYLOAD_INVALID";

/** Registry with no schemas. Every event then gets envelope and private-data validation only. */
export const EMPTY_PAYLOAD_SCHEMA_REGISTRY: PayloadSchemaRegistry = {
  validatorFor: () => undefined,
};

/** Registry backed by a fixed map keyed `"<EventType>@<schemaVersion>"`. */
export function createPayloadSchemaRegistry(
  validators: Readonly<Record<string, PayloadValidator>>,
): PayloadSchemaRegistry {
  return {
    validatorFor: (eventType, schemaVersion) =>
      Object.hasOwn(validators, `${eventType}@${String(schemaVersion)}`)
        ? validators[`${eventType}@${String(schemaVersion)}`]
        : undefined,
  };
}

export interface OutboxWriterOptions {
  readonly schemas?: PayloadSchemaRegistry;
  /** Correlation ID used when the event carries none. Defaults to the request async context, then a new ID. */
  readonly correlationId?: () => string | undefined;
  /** Injected for tests. */
  readonly now?: () => Date;
}

export class OutboxWriter implements OutboxWriterPort {
  private readonly tx: SqlTransaction;
  private readonly schemas: PayloadSchemaRegistry;
  private readonly fallbackCorrelationId: () => string | undefined;

  constructor(tx: SqlTransaction, options: OutboxWriterOptions = {}) {
    this.tx = tx;
    this.schemas = options.schemas ?? EMPTY_PAYLOAD_SCHEMA_REGISTRY;
    this.fallbackCorrelationId = options.correlationId ?? getCorrelationId;
  }

  async add(event: EventEnvelope): Promise<void> {
    const stamped = this.stampCorrelationId(event);
    // Envelope shape, then the private-data guard (EVT-005).
    assertValidEvent(stamped);
    this.validatePayload(stamped);

    const headers = { [CORRELATION_ID_AMQP_HEADER]: stamped.correlationId };
    await this.tx
      .$queryRaw`INSERT INTO "matching"."outbox" ("event_id", "event_type", "payload", "headers")
      VALUES (${stamped.eventId}::uuid, ${stamped.eventType}, ${JSON.stringify(stamped)}::jsonb, ${JSON.stringify(headers)}::jsonb)
      RETURNING "event_id"::text AS "event_id"`;
  }

  private stampCorrelationId(event: EventEnvelope): EventEnvelope {
    if (isValidCorrelationId(event.correlationId)) return event;
    const fallback = this.fallbackCorrelationId();
    return {
      ...event,
      correlationId: isValidCorrelationId(fallback)
        ? fallback
        : generateCorrelationId(),
    };
  }

  private validatePayload(event: EventEnvelope): void {
    const validate = this.schemas.validatorFor(
      event.eventType,
      event.schemaVersion,
    );
    if (validate === undefined) return;
    const result = validate(event.payload);
    if (!result.valid) {
      throw new AppError(
        500,
        EVENT_PAYLOAD_INVALID_CODE,
        "The event payload is invalid.",
        { eventType: event.eventType, issues: [...result.errors] },
      );
    }
  }
}
