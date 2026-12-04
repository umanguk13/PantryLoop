import type { ChannelSender, DeliveryAttemptStatus } from "./channel-sender.ts";

/** Call only after the notification has been persisted in the same transaction. */
export class InAppChannelSender implements ChannelSender {
  readonly channel = "IN_APP";

  async send(): Promise<DeliveryAttemptStatus> {
    return "DELIVERED";
  }
}
