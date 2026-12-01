/**
 * Outbox writer (EVT-001, EVT-004, EVT-006).
 *
 * Wraps the PL-000 outbox for one transaction. `add` stamps the correlation ID, validates the full
 * envelope (`assertValidEvent`, which also runs the private-data guard) and the payload against the
 * event's JSON Schema in `libs/contracts/events`, and only then inserts the row through the
 * transaction client. The row therefore commits or rolls back with the state change.
 * The stored `payload` column holds the complete envelope so the relay can republish it as is.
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
import type { ValidateFunction } from "ajv/dist/2020.js";
import type { Prisma } from "../../../../generated/prisma/client.ts";
import { ORGANIZATION_EVENT_TYPES } from "../../../../messaging/events.ts";
import type { OrganizationEventType } from "../../../../messaging/events.ts";
import type {
  OutboxWriter,
  PrismaTransaction,
} from "../prisma/unit-of-work.ts";
import auditEventRecorded from "@pantryloop/contracts/events/AuditEventRecorded.v1.schema.json" with { type: "json" };
import membershipChanged from "@pantryloop/contracts/events/MembershipChanged.v1.schema.json" with { type: "json" };
import ngoCapabilitiesChanged from "@pantryloop/contracts/events/NgoCapabilitiesChanged.v1.schema.json" with { type: "json" };
import organizationPublicProfileChanged from "@pantryloop/contracts/events/OrganizationPublicProfileChanged.v1.schema.json" with { type: "json" };
import organizationReactivated from "@pantryloop/contracts/events/OrganizationReactivated.v1.schema.json" with { type: "json" };
import organizationRegistered from "@pantryloop/contracts/events/OrganizationRegistered.v1.schema.json" with { type: "json" };
import organizationRejected from "@pantryloop/contracts/events/OrganizationRejected.v1.schema.json" with { type: "json" };
import organizationServiceAreaChanged from "@pantryloop/contracts/events/OrganizationServiceAreaChanged.v1.schema.json" with { type: "json" };
import organizationSuspended from "@pantryloop/contracts/events/OrganizationSuspended.v1.schema.json" with { type: "json" };
import organizationVerified from "@pantryloop/contracts/events/OrganizationVerified.v1.schema.json" with { type: "json" };
import verificationSubmitted from "@pantryloop/contracts/events/VerificationSubmitted.v1.schema.json" with { type: "json" };

export const EVENT_PAYLOAD_INVALID_CODE = "EVENT_PAYLOAD_INVALID";

const SCHEMAS: Readonly<Record<OrganizationEventType, object>> = {
  OrganizationRegistered: organizationRegistered,
  OrganizationPublicProfileChanged: organizationPublicProfileChanged,
  OrganizationVerified: organizationVerified,
  OrganizationRejected: organizationRejected,
  OrganizationSuspended: organizationSuspended,
  OrganizationReactivated: organizationReactivated,
  VerificationSubmitted: verificationSubmitted,
  NgoCapabilitiesChanged: ngoCapabilitiesChanged,
  OrganizationServiceAreaChanged: organizationServiceAreaChanged,
  MembershipChanged: membershipChanged,
  AuditEventRecorded: auditEventRecorded,
};

export type PayloadValidators = ReadonlyMap<string, ValidateFunction>;

/** Compiles the payload schema of every Organization_Service event (strict Ajv, like the contract script). */
export function compilePayloadValidators(
  schemas: Readonly<Record<string, object>> = SCHEMAS,
): PayloadValidators {
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  return new Map(
    ORGANIZATION_EVENT_TYPES.map((type) => {
      const schema = schemas[type];
      if (schema === undefined)
        throw new Error(`Missing payload schema for ${type}`);
      return [type, ajv.compile(schema)] as const;
    }),
  );
}

let defaultValidators: PayloadValidators | undefined;

/** Insert surface of the `outbox` table used by the writer. */
export interface OutboxDb {
  readonly outbox: {
    create(args: {
      data: {
        eventId: string;
        eventType: string;
        payload: Prisma.InputJsonValue;
        headers: Prisma.InputJsonValue;
      };
    }): Promise<unknown>;
  };
}

export interface OutboxWriterOptions {
  /** Correlation ID of the originating request; used when an event has none. */
  readonly correlationId?: string;
  readonly validators?: PayloadValidators;
}

export class PrismaOutboxWriter implements OutboxWriter {
  private readonly db: OutboxDb;
  private readonly correlationId: string | undefined;
  private readonly validators: PayloadValidators;

  public constructor(db: OutboxDb, options: OutboxWriterOptions = {}) {
    this.db = db;
    this.correlationId = options.correlationId;
    this.validators =
      options.validators ?? (defaultValidators ??= compilePayloadValidators());
  }

  public async add(event: EventEnvelope): Promise<void> {
    const stamped = this.stamp(event);
    // Envelope shape plus private-data guard (PL-000), then the event's own payload schema.
    assertValidEvent(stamped);
    const validate = this.validators.get(stamped.eventType);
    if (validate === undefined) {
      throw new AppError(
        500,
        EVENT_PAYLOAD_INVALID_CODE,
        "Unknown event type.",
        {
          eventType: stamped.eventType,
        },
      );
    }
    if (!validate(stamped.payload)) {
      throw new AppError(
        500,
        EVENT_PAYLOAD_INVALID_CODE,
        "The event payload is invalid.",
        {
          eventType: stamped.eventType,
          issues: (validate.errors ?? []).map(
            (e) => `${e.instancePath || "/"} ${e.message ?? "invalid"}`,
          ),
        },
      );
    }
    await this.db.outbox.create({
      data: {
        eventId: stamped.eventId,
        eventType: stamped.eventType,
        payload: stamped as unknown as Prisma.InputJsonValue,
        headers: outboxHeaders(stamped),
      },
    });
  }

  /** EVT-006: an event without a valid correlation ID gets the request's, else the ambient one. */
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

/** Factory shaped for `UnitOfWorkFactories.createOutboxWriter`. */
export function createOutboxWriter(
  tx: PrismaTransaction,
  options?: OutboxWriterOptions,
): OutboxWriter {
  return new PrismaOutboxWriter(tx.client, options);
}
