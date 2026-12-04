// Denied-access audit (SEC-004). Delegates to the shared transaction-bound audit
// writer so the audit row and its AuditEventRecorded outbox row stay atomic.
import { AuditWriter } from "../audit/audit-writer.ts";
import type { NotificationTx } from "./client.ts";

export class DenialAuditRepository {
  private readonly audit: AuditWriter;

  constructor(tx: NotificationTx) {
    this.audit = new AuditWriter(tx);
  }

  record(userId: string): Promise<void> {
    return this.audit.record({
      actor: userId,
      outcome: "DENIED",
      entry: {
        action: "NOTIFICATION_ACCESS",
        resource: "notification",
        metadata: {},
      },
    });
  }
}
