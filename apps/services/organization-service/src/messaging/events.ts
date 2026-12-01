/**
 * Typed builders for the eleven events published by Organization_Service (EVT-003).
 * Each builder returns a PL-000 event envelope (EVT-001) whose payload matches
 * `libs/contracts/events/<EventType>.v1.schema.json` (EVT-004).
 *
 * Payloads carry identifiers, enum values and versions only (EVT-005). Decision reasons,
 * legal names, document names, contact and address fields, and Invitation_Codes are never accepted
 * as input, so they cannot be emitted. Schema validation before the Outbox write is done by the
 * Outbox writer, not here.
 */
import type { EventEnvelope } from "@pantryloop/contracts";

export const EVENT_PRODUCER = "organization-service";
export const EVENT_SCHEMA_VERSION = 1;

export const ORGANIZATION_EVENT_TYPES = [
  "OrganizationRegistered",
  "OrganizationPublicProfileChanged",
  "OrganizationVerified",
  "OrganizationRejected",
  "OrganizationSuspended",
  "OrganizationReactivated",
  "VerificationSubmitted",
  "NgoCapabilitiesChanged",
  "OrganizationServiceAreaChanged",
  "MembershipChanged",
  "AuditEventRecorded",
] as const;
export type OrganizationEventType = (typeof ORGANIZATION_EVENT_TYPES)[number];

/** Repo-relative path of the JSON Schema for an event type. */
export function eventSchemaPath(eventType: OrganizationEventType): string {
  return `libs/contracts/events/${eventType}.v1.schema.json`;
}

/** Envelope fields supplied by the caller (EVT-006: `correlationId` comes from the request). */
export interface EventContext {
  readonly eventId: string;
  readonly occurredAt: string;
  readonly correlationId: string;
  readonly causationId: string | null;
}

export type SuspendableStatus = "PENDING" | "VERIFIED";
export type EventOrganizationType = "DONOR" | "NGO" | "DELIVERY_PARTNER";
export type EventOrganizationRole =
  | "DONOR_ADMIN"
  | "DONOR_STAFF"
  | "NGO_ADMIN"
  | "NGO_STAFF"
  | "DELIVERY_ADMIN"
  | "DELIVERY_OPERATOR";
export type MembershipChangeAction =
  "ADDED" | "ROLE_CHANGED" | "REMOVED" | "LEFT";

export interface OrganizationRegisteredPayload {
  readonly organizationId: string;
  readonly organizationType: EventOrganizationType;
  readonly aggregateVersion: number;
  readonly registeredByUserId: string;
}
export interface OrganizationPublicProfileChangedPayload {
  readonly organizationId: string;
  readonly aggregateVersion: number;
  readonly displayName: string;
}
export interface OrganizationVerifiedPayload {
  readonly organizationId: string;
  readonly aggregateVersion: number;
}
export interface OrganizationRejectedPayload {
  readonly organizationId: string;
  readonly aggregateVersion: number;
  readonly verificationCaseId: string;
}
export interface OrganizationSuspendedPayload {
  readonly organizationId: string;
  readonly aggregateVersion: number;
  readonly previousStatus: SuspendableStatus;
}
export interface OrganizationReactivatedPayload {
  readonly organizationId: string;
  readonly aggregateVersion: number;
  readonly restoredStatus: SuspendableStatus;
}
export interface VerificationSubmittedPayload {
  readonly organizationId: string;
  readonly verificationCaseId: string;
  readonly aggregateVersion: number;
  readonly attemptNumber: number;
}
export interface NgoCapabilitiesChangedPayload {
  readonly organizationId: string;
  readonly aggregateVersion: number;
  readonly capabilityVersion: number;
  readonly codes: readonly string[];
}
export interface OrganizationServiceAreaChangedPayload {
  readonly organizationId: string;
  readonly aggregateVersion: number;
  readonly activeServiceAreaIds: readonly string[];
}
export interface MembershipChangedPayload {
  readonly organizationId: string;
  readonly userId: string;
  readonly role: EventOrganizationRole;
  readonly action: MembershipChangeAction;
}
export interface AuditEventRecordedPayload {
  readonly actor: string;
  readonly action: string;
  readonly resource: string;
  readonly outcome: string;
  readonly occurredAt: string;
  readonly correlationId: string;
}

function envelope<T extends object>(
  eventType: OrganizationEventType,
  aggregateId: string,
  ctx: EventContext,
  payload: T,
): EventEnvelope {
  return {
    eventId: ctx.eventId,
    eventType,
    schemaVersion: EVENT_SCHEMA_VERSION,
    occurredAt: ctx.occurredAt,
    correlationId: ctx.correlationId,
    causationId: ctx.causationId,
    producer: EVENT_PRODUCER,
    aggregateId,
    // Copy field by field through spread so later input mutation cannot alter the event.
    payload: { ...payload } as Record<string, unknown>,
  };
}

export function buildOrganizationRegistered(
  ctx: EventContext,
  p: OrganizationRegisteredPayload,
): EventEnvelope {
  return envelope("OrganizationRegistered", p.organizationId, ctx, {
    organizationId: p.organizationId,
    organizationType: p.organizationType,
    aggregateVersion: p.aggregateVersion,
    registeredByUserId: p.registeredByUserId,
  });
}

export function buildOrganizationPublicProfileChanged(
  ctx: EventContext,
  p: OrganizationPublicProfileChangedPayload,
): EventEnvelope {
  return envelope("OrganizationPublicProfileChanged", p.organizationId, ctx, {
    organizationId: p.organizationId,
    aggregateVersion: p.aggregateVersion,
    displayName: p.displayName,
  });
}

export function buildOrganizationVerified(
  ctx: EventContext,
  p: OrganizationVerifiedPayload,
): EventEnvelope {
  return envelope("OrganizationVerified", p.organizationId, ctx, {
    organizationId: p.organizationId,
    aggregateVersion: p.aggregateVersion,
  });
}

/** The decision reason is deliberately not an input (EVT-005). */
export function buildOrganizationRejected(
  ctx: EventContext,
  p: OrganizationRejectedPayload,
): EventEnvelope {
  return envelope("OrganizationRejected", p.organizationId, ctx, {
    organizationId: p.organizationId,
    aggregateVersion: p.aggregateVersion,
    verificationCaseId: p.verificationCaseId,
  });
}

export function buildOrganizationSuspended(
  ctx: EventContext,
  p: OrganizationSuspendedPayload,
): EventEnvelope {
  return envelope("OrganizationSuspended", p.organizationId, ctx, {
    organizationId: p.organizationId,
    aggregateVersion: p.aggregateVersion,
    previousStatus: p.previousStatus,
  });
}

export function buildOrganizationReactivated(
  ctx: EventContext,
  p: OrganizationReactivatedPayload,
): EventEnvelope {
  return envelope("OrganizationReactivated", p.organizationId, ctx, {
    organizationId: p.organizationId,
    aggregateVersion: p.aggregateVersion,
    restoredStatus: p.restoredStatus,
  });
}

export function buildVerificationSubmitted(
  ctx: EventContext,
  p: VerificationSubmittedPayload,
): EventEnvelope {
  return envelope("VerificationSubmitted", p.organizationId, ctx, {
    organizationId: p.organizationId,
    verificationCaseId: p.verificationCaseId,
    aggregateVersion: p.aggregateVersion,
    attemptNumber: p.attemptNumber,
  });
}

export function buildNgoCapabilitiesChanged(
  ctx: EventContext,
  p: NgoCapabilitiesChangedPayload,
): EventEnvelope {
  return envelope("NgoCapabilitiesChanged", p.organizationId, ctx, {
    organizationId: p.organizationId,
    aggregateVersion: p.aggregateVersion,
    capabilityVersion: p.capabilityVersion,
    codes: [...p.codes],
  });
}

export function buildOrganizationServiceAreaChanged(
  ctx: EventContext,
  p: OrganizationServiceAreaChangedPayload,
): EventEnvelope {
  return envelope("OrganizationServiceAreaChanged", p.organizationId, ctx, {
    organizationId: p.organizationId,
    aggregateVersion: p.aggregateVersion,
    activeServiceAreaIds: [...p.activeServiceAreaIds],
  });
}

export function buildMembershipChanged(
  ctx: EventContext,
  p: MembershipChangedPayload,
): EventEnvelope {
  return envelope("MembershipChanged", p.organizationId, ctx, {
    organizationId: p.organizationId,
    userId: p.userId,
    role: p.role,
    action: p.action,
  });
}

/** Mirrors `audit_event` columns except free-text `metadata`, which is never emitted. */
export function buildAuditEventRecorded(
  ctx: EventContext,
  p: AuditEventRecordedPayload,
): EventEnvelope {
  return envelope("AuditEventRecorded", p.resource, ctx, {
    actor: p.actor,
    action: p.action,
    resource: p.resource,
    outcome: p.outcome,
    occurredAt: p.occurredAt,
    correlationId: p.correlationId,
  });
}
