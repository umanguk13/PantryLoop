import type { Channel, Recipient } from "../../domain/notification-types.ts";

export type DeliveryAttemptStatus =
  | "DELIVERED"
  | "SUPPRESSED_BY_PREFERENCE"
  | "TEMPLATE_MISSING"
  | "NOT_IMPLEMENTED"
  | "FAILED";

export interface ChannelSender {
  readonly channel: Channel;
  send(args: {
    readonly recipient: Recipient;
    readonly title: string;
    readonly body: string;
    readonly deepLink: string;
  }): Promise<DeliveryAttemptStatus>;
}

export type ChannelSenderRegistry = ReadonlyMap<Channel, ChannelSender>;
