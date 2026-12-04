#!/usr/bin/env node
import { createHash } from "node:crypto";
import { createReadStream, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const reportPath = join(
  root,
  "docs",
  "architecture",
  "frontend-cuba-inspection.md",
);

export async function sha256File(filePath) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  return hash.digest("hex").toUpperCase();
}

export function readRecordedSha256(path = reportPath) {
  const report = readFileSync(path, "utf8");
  const match = report.match(/^SHA-256:\s*`?([A-Fa-f0-9]{64})`?\s*$/im);
  if (!match) {
    throw new Error("Inspection report does not contain a recorded SHA-256.");
  }
  return match[1].toUpperCase();
}

export async function verifyCubaArchive(filePath, expectedSha256) {
  const actual = await sha256File(filePath);
  if (actual !== expectedSha256.toUpperCase()) {
    throw new Error(
      "CUBA archive SHA-256 does not match the inspection report.",
    );
  }
  return actual;
}

async function main() {
  const [archivePath] = process.argv.slice(2);
  if (!archivePath || process.argv.length !== 3) {
    console.error(
      "Usage: node tools/scripts/verify-cuba-archive.mjs <original-archive-path>",
    );
    process.exitCode = 2;
    return;
  }
  try {
    const expected = readRecordedSha256();
    const actual = await verifyCubaArchive(archivePath, expected);
    console.log(`CUBA archive SHA-256 verified: ${actual}`);
  } catch (error) {
    console.error(
      `CUBA archive verification failed: ${error instanceof Error ? error.message : "unknown error"}`,
    );
    process.exitCode = 1;
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await main();
}
