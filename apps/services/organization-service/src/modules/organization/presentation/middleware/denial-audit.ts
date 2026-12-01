/**
 * DENIED audit port for the authorization middleware (FR-111, SEC-004).
 *
 * The middleware depends on this port only. `createDenialAuditRecorder` adapts it to the unit of
 * work, so the audit row and its `AuditEventRecorded` outbox event are written in one transaction.
 * Records carry a fixed reason code and an organization id that passed UUID validation, never a
 * raw client value, so no private data can enter the audit trail.
 */
import type { OrganizationUnitOfWork } from "../../infrastructure/prisma/unit-of-work.ts";

export type DenialReason =
  "NOT_A_MEMBER" | "ROLE_NOT_PERMITTED" | "NOT_PLATFORM_ADMIN";

export interface DenialRecord {
  readonly actorUserId: string;
  readonly reason: DenialReason;
  readonly correlationId: string;
  /** Present only when the route's organization id is a well-formed UUID. */
  readonly organizationId?: string;
}

export interface DenialAuditRecorder {
  recordDenied(record: DenialRecord): Promise<void>;
}

export function createDenialAuditRecorder(
  unitOfWork: OrganizationUnitOfWork<unknown>,
): DenialAuditRecorder {
  return {
    recordDenied: (record) =>
      unitOfWork.run(async ({ audit }) => {
        await audit.record({
          actor: record.actorUserId,
          action: "access.denied",
          resource:
            record.organizationId === undefined
              ? "organization"
              : `organization:${record.organizationId}`,
          outcome: "DENIED",
          correlationId: record.correlationId,
          metadata: {
            denialReason: record.reason,
            ...(record.organizationId === undefined
              ? {}
              : { organizationId: record.organizationId }),
          },
        });
      }),
  };
}
