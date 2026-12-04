import type { NotificationTx } from "./client.ts";
import type { Prisma } from "./generated/client.ts";

export class DeliveryAttemptRepository {
  private readonly tx: NotificationTx;

  constructor(tx: NotificationTx) {
    this.tx = tx;
  }

  create(data: Prisma.DeliveryAttemptUncheckedCreateInput) {
    return this.tx.deliveryAttempt.create({ data });
  }
}
