import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { DEAD_LETTER_EXCHANGE, EVENTS_EXCHANGE } from "./index.ts";

interface Definitions {
  exchanges: { name: string; type: string; durable: boolean }[];
  queues: { name: string; arguments: Record<string, unknown> }[];
  bindings: { source: string; destination: string; routing_key: string }[];
}

const defs = JSON.parse(
  readFileSync(
    new URL(
      "../../../../infrastructure/rabbitmq/definitions.json",
      import.meta.url,
    ),
    "utf8",
  ),
) as Definitions;

test("topology: topic events exchange and direct dead-letter exchange", () => {
  const ex = Object.fromEntries(defs.exchanges.map((e) => [e.name, e]));
  assert.equal(ex[EVENTS_EXCHANGE]?.type, "topic");
  assert.equal(ex[DEAD_LETTER_EXCHANGE]?.type, "direct");
  assert.ok(defs.exchanges.every((e) => e.durable));
});

test("topology: every consumer queue dead-letters to a bound .dlq queue", () => {
  const names = new Set(defs.queues.map((q) => q.name));
  const consumerQueues = defs.queues.filter((q) => !q.name.endsWith(".dlq"));
  assert.ok(consumerQueues.length > 0);
  for (const q of consumerQueues) {
    assert.equal(q.arguments["x-dead-letter-exchange"], DEAD_LETTER_EXCHANGE);
    assert.equal(q.arguments["x-dead-letter-routing-key"], q.name);
    assert.ok(names.has(`${q.name}.dlq`), `${q.name} has a DLQ`);
    assert.ok(
      defs.bindings.some(
        (b) =>
          b.source === DEAD_LETTER_EXCHANGE &&
          b.destination === `${q.name}.dlq` &&
          b.routing_key === q.name,
      ),
    );
    assert.ok(
      defs.bindings.some(
        (b) => b.source === EVENTS_EXCHANGE && b.destination === q.name,
      ),
    );
  }
});
