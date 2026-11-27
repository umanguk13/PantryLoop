import assert from "node:assert/strict";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { tcpDependencyCheck } from "./dependency-checks.ts";

const base = { name: "database", defaultPort: 5432, critical: true } as const;

async function openPort(): Promise<{ port: number; close: () => void }> {
  const server = createServer();
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  return {
    port: (server.address() as AddressInfo).port,
    close: () => server.close(),
  };
}

test("no check is created when the URL is not configured", () => {
  assert.equal(tcpDependencyCheck({ ...base, url: undefined }), undefined);
  assert.equal(tcpDependencyCheck({ ...base, url: "" }), undefined);
});

test("check keeps name and criticality", () => {
  const check = tcpDependencyCheck({
    ...base,
    url: "postgresql://u:p@127.0.0.1/db",
  });
  assert.equal(check?.name, "database");
  assert.equal(check?.critical, true);
});

test("check resolves true for a reachable port and false once it is closed", async () => {
  const { port, close } = await openPort();
  const check = tcpDependencyCheck({
    ...base,
    url: `postgresql://u:p@127.0.0.1:${port}/db`,
    timeoutMs: 500,
  });
  assert.ok(check);
  assert.equal(await check.check(), true);
  close();
  assert.equal(await check.check(), false);
});
