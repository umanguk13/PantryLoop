import assert from "node:assert/strict";
import { test } from "node:test";
import { createChannelSenderRegistry } from "../src/modules/notification/infrastructure/channels/registry.ts";

test("in-app sender reports delivery and inactive channels report not implemented", async () => {
  const registry = createChannelSenderRegistry();
  const input = {
    recipient: {
      userId: "test-user",
      organizationId: null,
      role: "DONOR_ADMIN" as const,
    },
    title: "Test",
    body: "Test",
    deepLink: "/notifications",
  };
  assert.equal(await registry.get("IN_APP")?.send(input), "DELIVERED");
  for (const channel of ["EMAIL", "WHATSAPP", "PUSH", "SMS"] as const) {
    assert.equal(await registry.get(channel)?.send(input), "NOT_IMPLEMENTED");
  }
});
