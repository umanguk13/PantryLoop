/**
 * Outbox writer (EVT-001, EVT-005, EVT-006).
 *
 * Wraps the PL-000 outbox for one transaction. `add` stamps the correlation ID, validates the full
 * envelope (`assertValidEvent`, which also runs the private-data guard) and the payload against the
 * event's JSON Schema, and only then inserts the row through the transaction client. The row therefore
 * commits or rolls back with the state change. The stored `payload` column holds the complete envelope so
 * the relay can republish it as is.
 *
 * Payload schemas are injected as validators (see `compilePayloadValidators`), so this file does not
 * depend on the event schema files or builders.
 */
import {
  AppError,
  assertValidEvent,
  generateCorrelationId,
  getCorrelationId,
  isValidCorrelationId,
  outboxHeaders,
} from "@pantryloop/backend-common";
import type { EventEnvelope } from "@pantryloop/contracts";
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import type { ReservationTx } from "../prisma/client.ts";
import type { OutboxWriterPort } from "../prisma/unit-of-work.ts";

export const EVENT_PAYLOAD_INVALID_CODE = "EVENT_PAYLOAD_INVALID";

/** Result of validating one payload. `issues` hold schema paths and messages, never payload values. */
export type PayloadValidator = (payload: unknown) => {
  readonly valid: boolean;
  readonly issues: readonly string[];
};

export type PayloadValidators = ReadonlyMap<string, PayloadValidator>;

/**
 * Compiles one strict Ajv validator per event type from its JSON Schema
 * (`libs/contracts/events/<EventType>.v1.schema.json`), like the contract validation script.
 */
export function compilePayloadValidators(
  schemas: Readonly<Record<string, object>>,
): PayloadValidators {
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  // The event schemas use `format: uuid` and `date-time`. ajv-formats ships a CommonJS default export.
  (addFormats as unknown as (instance: Ajv2020) => void)(ajv);
  const validators = new Map<string, PayloadValidator>();
  for (const [eventType, schema] of Object.entries(schemas)) {
    const validate = ajv.compile(schema);
    validators.set(eventType, (payload) => {
      const valid = validate(payload) === true;
      return {
        valid,
        issues: valid
          ? []
          : (validate.errors ?? []).map(
              (e) => `${e.instancePath || "/"} ${e.message ?? "invalid"}`,
            ),
      };
    });
  }
  return validators;
}

/** Insert surface of the `outbox` table used by the writer. */
export interface OutboxDb {
  readonly outbox: {
    create(args: {
      data: {
        eventId: string;
        eventType: string;
        payload: object;
        headers: object;
      };
    }): Promise<unknown>;
  };
}

export interface OutboxWriterOptions {
  /** Payload validators keyed by event type. Required: an event type without one is rejected. */
  readonly validators: PayloadValidators;
  /** Correlation ID of the originating request; used when an event has none. */
  readonly correlationId?: string;
}

export class PrismaOutboxWriter implements OutboxWriterPort {
  private readonly db: OutboxDb;
  private readonly correlationId: string | undefined;
  private readonly validators: PayloadValidators;

  constructor(db: OutboxDb, options: OutboxWriterOptions) {
    this.db = db;
    this.correlationId = options.correlationId;
    this.validators = options.validators;
  }

  async add(event: EventEnvelope): Promise<void> {
    const stamped = this.stamp(event);
    // Envelope shape plus private-data guard (PL-000), then the event's own payload schema.
    assertValidEvent(stamped);
    const validate = this.validators.get(stamped.eventType);
    if (validate === undefined) {
      throw new AppError(
        500,
        EVENT_PAYLOAD_INVALID_CODE,
        "Unknown event type.",
        { eventType: stamped.eventType },
      );
    }
    const result = validate(stamped.payload);
    if (!result.valid) {
      throw new AppError(
        500,
        EVENT_PAYLOAD_INVALID_CODE,
        "The event payload is invalid.",
        { eventType: stamped.eventType, issues: [...result.issues] },
      );
    }
    await this.db.outbox.create({
      data: {
        eventId: stamped.eventId,
        eventType: stamped.eventType,
        payload: stamped,
        headers: outboxHeaders(stamped),
      },
    });
  }

  /** An event without a valid correlation ID gets the request's, else the ambient one (EVT-007). */
  private stamp(event: EventEnvelope): EventEnvelope {
    if (isValidCorrelationId(event.correlationId)) return event;
    const correlationId =
      this.correlationId !== undefined &&
      isValidCorrelationId(this.correlationId)
        ? this.correlationId
        : (getCorrelationId() ?? generateCorrelationId());
    return { ...event, correlationId };
  }
}

/** Factory shaped for `UnitOfWorkFactories.outbox`. */
export function createOutboxWriter(
  tx: ReservationTx,
  options: OutboxWriterOptions,
): OutboxWriterPort {
  return new PrismaOutboxWriter(tx, options);
}
