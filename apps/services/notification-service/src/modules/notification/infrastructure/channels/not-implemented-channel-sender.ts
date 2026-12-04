import type { Channel } from "../../domain/notification-types.ts";
import type { ChannelSender, DeliveryAttemptStatus } from "./channel-sender.ts";

export class NotImplementedChannelSender implements ChannelSender {
  readonly channel: Exclude<Channel, "IN_APP">;

  constructor(channel: Exclude<Channel, "IN_APP">) {
    this.channel = channel;
  }

  async send(): Promise<DeliveryAttemptStatus> {
    return "NOT_IMPLEMENTED";
  }
}
