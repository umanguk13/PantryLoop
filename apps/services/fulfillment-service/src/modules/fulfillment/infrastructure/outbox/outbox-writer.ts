import { outboxHeaders } from "@pantryloop/backend-common";
import type { EventEnvelope } from "@pantryloop/contracts";
import { assertFulfillmentEvent } from "../../../../messaging/events.ts";
import type { FulfillmentTx } from "../prisma/client.ts";
import type { Prisma } from "../prisma/generated/client.ts";

export class PrismaOutboxWriter {
  private readonly tx: FulfillmentTx;
  constructor(tx: FulfillmentTx) {
    this.tx = tx;
  }

  async add(event: EventEnvelope): Promise<void> {
    assertFulfillmentEvent(event);
    await this.tx.outbox.create({
      data: {
        eventId: event.eventId,
        eventType: event.eventType,
        payload: event as unknown as Prisma.InputJsonValue,
        headers: outboxHeaders(event),
      },
    });
  }
}
