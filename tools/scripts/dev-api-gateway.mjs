#!/usr/bin/env node
// The development gateway is the app startup point for optional demo-user seeding.
import { spawn, spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const seed = spawnSync(
  process.execPath,
  [join(root, "tools", "scripts", "db", "seed-demo-users.mjs")],
  { cwd: root, stdio: "inherit", env: process.env },
);
if (seed.error) throw seed.error;
if (seed.status !== 0) process.exit(seed.status ?? 1);

const gateway = spawn(process.execPath, ["src/server.ts"], {
  cwd: join(root, "apps", "api-gateway"),
  stdio: "inherit",
  env: process.env,
});

gateway.on("error", (error) => {
  console.error(`api-gateway failed to start (${error.name}).`);
  process.exitCode = 1;
});
gateway.on("exit", (code, signal) => {
  process.exitCode = code ?? (signal === null ? 1 : 0);
});
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => gateway.kill(signal));
}
