import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { AppError } from "@pantryloop/backend-common";
import {
  DEFAULT_SNAPSHOT_PAGE_SIZE,
  MAX_SNAPSHOT_PAGE_SIZE,
  decodeSnapshotCursor,
  encodeSnapshotCursor,
  parseSnapshotLimit,
} from "../src/modules/organization/application/read-models.ts";

// PL-003 task 13.1. Pure cursor and limit handling for the bulk snapshots (FR-065).

const ID = "0b9a4c0e-1b1f-4a3b-9b52-7d1d6a1f2c33";

function assertInvalid(run: () => unknown, field: string): void {
  assert.throws(run, (error: unknown) => {
    assert.ok(error instanceof AppError);
    assert.equal(error.status, 400);
    assert.equal(error.code, "VALIDATION_FAILED");
    assert.equal(
      JSON.stringify(error.details).includes(`"field":"${field}"`),
      true,
    );
    return true;
  });
}

describe("snapshot cursor", () => {
  test("round-trips position and is opaque base64url", () => {
    const createdAt = new Date("2026-03-04T05:06:07.089Z");
    const cursor = encodeSnapshotCursor({ createdAt, id: ID });
    assert.match(cursor, /^[A-Za-z0-9_-]+$/);
    assert.ok(!cursor.includes(ID));
    assert.deepEqual(decodeSnapshotCursor(cursor), { createdAt, id: ID });
  });

  test("rejects garbage, wrong shapes, bad ids and bad timestamps", () => {
    const enc = (value: unknown) =>
      Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
    for (const bad of [
      "not a cursor!",
      "e30",
      enc(null),
      enc({ c: "2026-01-01T00:00:00.000Z", i: "nope" }),
      enc({ c: "yesterday", i: ID }),
      enc({ c: "2026-01-01", i: ID }),
      enc({ c: 5, i: ID }),
      "A".repeat(300),
    ]) {
      assertInvalid(() => decodeSnapshotCursor(bad), "cursor");
    }
  });
});

describe("snapshot limit", () => {
  test("defaults when absent and accepts 1..max", () => {
    assert.equal(parseSnapshotLimit(undefined), DEFAULT_SNAPSHOT_PAGE_SIZE);
    assert.equal(parseSnapshotLimit("1"), 1);
    assert.equal(
      parseSnapshotLimit(String(MAX_SNAPSHOT_PAGE_SIZE)),
      MAX_SNAPSHOT_PAGE_SIZE,
    );
  });

  test("rejects zero, over max, non-numeric and repeated values", () => {
    for (const bad of [
      "0",
      String(MAX_SNAPSHOT_PAGE_SIZE + 1),
      "-1",
      "1.5",
      "abc",
      "",
      ["1", "2"],
    ]) {
      assertInvalid(() => parseSnapshotLimit(bad), "limit");
    }
  });
});
