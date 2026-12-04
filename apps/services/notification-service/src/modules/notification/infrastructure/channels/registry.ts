import type { Channel } from "../../domain/notification-types.ts";
import type { ChannelSender, ChannelSenderRegistry } from "./channel-sender.ts";
import { InAppChannelSender } from "./in-app-channel-sender.ts";
import { NotImplementedChannelSender } from "./not-implemented-channel-sender.ts";

export function createChannelSenderRegistry(): ChannelSenderRegistry {
  return new Map<Channel, ChannelSender>([
    ["IN_APP", new InAppChannelSender()],
    ["EMAIL", new NotImplementedChannelSender("EMAIL")],
    ["WHATSAPP", new NotImplementedChannelSender("WHATSAPP")],
    ["PUSH", new NotImplementedChannelSender("PUSH")],
    ["SMS", new NotImplementedChannelSender("SMS")],
  ]);
}
