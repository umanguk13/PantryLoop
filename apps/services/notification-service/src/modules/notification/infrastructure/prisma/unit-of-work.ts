import { AppError } from "@pantryloop/backend-common";
import { Prisma } from "./generated/client.ts";
import type { PrismaClient } from "./generated/client.ts";
import { AuditWriter } from "../audit/audit-writer.ts";
import { DeliveryAttemptRepository } from "./delivery-attempt.repository.ts";
import { DenialAuditRepository } from "./denial-audit.repository.ts";
import { InboxRepository } from "./inbox.repository.ts";
import { NotificationRepository } from "./notification.repository.ts";
import { PreferenceRepository } from "./preference.repository.ts";
import { TemplateRepository } from "./template.repository.ts";

export class UnitOfWork {
  private readonly client: PrismaClient;

  constructor(client: PrismaClient) {
    this.client = client;
  }

  run<T>(
    work: (context: {
      readonly notifications: NotificationRepository;
      readonly preferences: PreferenceRepository;
      readonly templates: TemplateRepository;
      readonly deliveryAttempts: DeliveryAttemptRepository;
      readonly denialAudit: DenialAuditRepository;
      readonly inbox: InboxRepository;
      readonly audit: AuditWriter;
    }) => Promise<T>,
  ): Promise<T> {
    return this.client
      .$transaction((tx) =>
        work({
          notifications: new NotificationRepository(tx),
          preferences: new PreferenceRepository(tx),
          templates: new TemplateRepository(tx),
          deliveryAttempts: new DeliveryAttemptRepository(tx),
          denialAudit: new DenialAuditRepository(tx),
          inbox: new InboxRepository(tx),
          audit: new AuditWriter(tx),
        }),
      )
      .catch((error: unknown) => {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          ["P1001", "P1002", "P1008", "P1017"].includes(error.code)
        ) {
          throw new AppError(
            503,
            "UPSTREAM_UNAVAILABLE",
            "A required service is temporarily unavailable.",
          );
        }
        throw error;
      });
  }
}
