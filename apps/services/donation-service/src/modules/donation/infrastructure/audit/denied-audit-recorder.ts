import type { DonationUnitOfWork } from "../prisma/repositories.ts";
import type { DeniedAuditRecorder } from "../../presentation/middleware/tenant-scope.middleware.ts";

/**
 * Records the DENIED audit event of the tenant resolver (FR-121, SEC-004) through the unit of work, so the
 * audit row and its `AuditEventRecorded` outbox event commit together. The entry carries no organization id,
 * address or contact: the caller's header value is untrusted and stays out of the trail.
 */
export function createDeniedAuditRecorder(
  uow: DonationUnitOfWork,
): DeniedAuditRecorder {
  return {
    recordDenied: async (entry) => {
      await uow.run(({ audit }) =>
        audit.record({
          actor: entry.actor,
          action: "ACCESS_DENIED",
          resource: entry.resourceType.toLowerCase(),
          outcome: "DENIED",
          ...(entry.correlationId !== undefined && {
            correlationId: entry.correlationId,
          }),
          metadata: {
            resourceType: entry.resourceType,
            reasonCode: entry.reasonCode,
          },
        }),
      );
    },
  };
}
