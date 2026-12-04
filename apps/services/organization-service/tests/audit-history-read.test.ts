import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import {
  ORGANIZATION_VISIBLE_AUDIT_ACTIONS,
  createAuditHistory,
  decodeAuditCursor,
  encodeAuditCursor,
  type AuditReadDb,
} from "../src/modules/organization/application/audit-history.ts";
import { AUDIT_METADATA_ALLOWLIST } from "../src/modules/organization/infrastructure/audit/audit-writer.ts";

// PL-003 task 11.3 unit tests: cursor codec, limit validation, visible action set.

// Validation failures must happen before any database read.
const unreachableDb = {
  auditEvent: {
    findMany: () => {
      throw new Error("database must not be read");
    },
  },
} as unknown as AuditReadDb;

describe("audit history unit", () => {
  test("cursor round-trips and rejects malformed values", () => {
    const position = {
      occurredAt: new Date("2026-01-02T03:04:05.678Z"),
      id: randomUUID(),
    };
    assert.deepEqual(decodeAuditCursor(encodeAuditCursor(position)), position);
    for (const bad of [
      "",
      "not-base64-json",
      Buffer.from("[1,2]").toString("base64url"),
      Buffer.from(JSON.stringify(["x", "y"])).toString("base64url"),
    ]) {
      assert.throws(() => decodeAuditCursor(bad), {
        code: "VALIDATION_FAILED",
      });
    }
  });

  test("invalid limit and cursor are 400 before any database read", async () => {
    const history = createAuditHistory({ db: unreachableDb, maxLimit: 50 });
    const organizationId = randomUUID();
    for (const limit of [0, -1, 1.5, 51]) {
      await assert.rejects(
        history.listAuditHistory({ organizationId, view: "all", limit }),
        { code: "VALIDATION_FAILED" },
      );
    }
    await assert.rejects(
      history.listAuditHistory({
        organizationId,
        view: "all",
        cursor: "bogus",
      }),
      { code: "VALIDATION_FAILED" },
    );
  });

  test("organization-visible set uses only known actions and hides platform-side and sensitive ones", () => {
    for (const action of ORGANIZATION_VISIBLE_AUDIT_ACTIONS) {
      assert.ok(action in AUDIT_METADATA_ALLOWLIST, action);
    }
    for (const hidden of [
      "access.denied",
      "account.status_change",
      "private_contact.change",
      "private_contact.admin_read",
      "document.access",
    ]) {
      assert.ok(!ORGANIZATION_VISIBLE_AUDIT_ACTIONS.includes(hidden), hidden);
    }
  });
});
