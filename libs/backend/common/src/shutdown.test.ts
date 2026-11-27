import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import express from "express";
import { registerGracefulShutdown } from "./index.ts";
import { capturingLogger, listen } from "./test-helpers.ts";

test("shutdown closes the server, runs hooks in reverse order, exits 0, and is idempotent", async () => {
  const { logger } = capturingLogger();
  const { server, url } = await listen(
    express().get("/", (_q, r) => r.send("ok")),
  );
  const order: string[] = [];
  const exits: number[] = [];
  const handle = registerGracefulShutdown({
    server,
    logger,
    exit: (code) => exits.push(code),
    signalSource: new EventEmitter() as unknown as NodeJS.Process,
    hooks: [
      { name: "db", run: () => void order.push("db") },
      { name: "broker", run: () => void order.push("broker") },
    ],
  });
  assert.equal(handle.isShuttingDown(), false);
  const [a, b] = await Promise.all([
    handle.shutdown("test"),
    handle.shutdown("again"),
  ]);
  assert.deepEqual([a, b], [0, 0]);
  assert.deepEqual(order, ["broker", "db"]);
  assert.deepEqual(exits, [0]);
  assert.equal(handle.isShuttingDown(), true);
  await assert.rejects(fetch(url));
});

test("shutdown responds to SIGTERM, continues after a failing hook and exits 1", async () => {
  const { logger, raw } = capturingLogger();
  const source = new EventEmitter();
  const ran: string[] = [];
  const exited = new Promise<number>((resolve) => {
    registerGracefulShutdown({
      logger,
      exit: resolve,
      signalSource: source as unknown as NodeJS.Process,
      hooks: [
        { name: "first", run: () => void ran.push("first") },
        {
          name: "bad",
          run: () => {
            throw new Error("boom");
          },
        },
      ],
    });
  });
  source.emit("SIGTERM");
  assert.equal(await exited, 1);
  assert.deepEqual(ran, ["first"]);
  assert.ok(raw.some((l) => l.includes("Shutdown hook failed")));
});

test("shutdown times out with exit code 1 when a hook hangs", async () => {
  const { logger } = capturingLogger();
  const handle = registerGracefulShutdown({
    logger,
    timeoutMs: 50,
    exit: () => undefined,
    signalSource: new EventEmitter() as unknown as NodeJS.Process,
    hooks: [{ name: "hang", run: () => new Promise<void>(() => undefined) }],
  });
  assert.equal(await handle.shutdown("test"), 1);
  handle.dispose();
});
