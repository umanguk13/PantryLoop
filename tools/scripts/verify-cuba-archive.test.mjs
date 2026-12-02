import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { verifyCubaArchive } from "./verify-cuba-archive.mjs";

test("verifies the recorded archive checksum", async () => {
  const directory = mkdtempSync(join(tmpdir(), "cuba-archive-"));
  try {
    const archive = join(directory, "archive.zip");
    const contents = Buffer.from("inspection fixture");
    writeFileSync(archive, contents);
    const expected = createHash("sha256").update(contents).digest("hex");

    assert.equal(
      await verifyCubaArchive(archive, expected),
      expected.toUpperCase(),
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("rejects an archive whose contents changed", async () => {
  const directory = mkdtempSync(join(tmpdir(), "cuba-archive-"));
  try {
    const archive = join(directory, "archive.zip");
    writeFileSync(archive, "changed");

    await assert.rejects(
      verifyCubaArchive(archive, "0".repeat(64)),
      /does not match the inspection report/,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
