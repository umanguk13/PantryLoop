import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createManageOrganizationStatus } from "../src/modules/organization/application/manage-organization-status.ts";

// PL-003 task 11.1 unit tests against an in-memory unit of work. The database behaviour (row lock,
// SQL, append-only history, outbox) is covered by tests/integration/organization-status.test.ts.

const ORG = "00000000-0000-4000-8000-000000000001";
const ADMIN = "00000000-0000-4000-8000-0000000000aa";

function setup(status: string, before: string | null = null) {
  const org = {
    id: ORG,
    status,
    statusBeforeSuspension: before,
    aggregateVersion: 3,
  };
  const history: Array<Record<string, unknown>> = [];
  const audits: Array<Record<string, unknown>> = [];
  const events: Array<{ eventType: string; payload: Record<string, unknown> }> =
    [];
  let missing = false;
  let stale = false;
  const context = {
    tx: {
      onCommit: () => undefined,
      client: {
        $queryRaw: () =>
          Promise.resolve(
            missing ? [] : [{ organization_type: "DONOR", status: org.status }],
          ),
      },
    },
    repositories: {
      organizations: {
        findByIdForInternal: () => Promise.resolve({ ...org }),
        updateStatusForInternal: (
          _id: string,
          version: number,
          next: { status: string; statusBeforeSuspension: string | null },
        ) => {
          if (stale || version !== org.aggregateVersion)
            return Promise.resolve(false);
          org.status = next.status;
          org.statusBeforeSuspension = next.statusBeforeSuspension;
          org.aggregateVersion += 1;
          return Promise.resolve(true);
        },
      },
      statusHistory: {
        appendForInternal: (entry: Record<string, unknown>) => {
          history.push(entry);
          return Promise.resolve();
        },
      },
    },
    audit: {
      record: (input: Record<string, unknown>) => {
        audits.push(input);
        return Promise.resolve();
      },
    },
    outbox: {
      add: (event: { eventType: string; payload: Record<string, unknown> }) => {
        events.push(event);
        return Promise.resolve();
      },
    },
  };
  const uow = {
    run: <T>(work: (c: typeof context) => Promise<T>) => work(context),
    asCommonUnitOfWork: () => {
      throw new Error("not used");
    },
  };
  const svc = createManageOrganizationStatus({
    uow: uow as never,
    now: () => new Date("2025-01-01T00:00:00Z"),
    newId: () => "00000000-0000-4000-8000-0000000000ee",
  });
  return {
    svc,
    org,
    history,
    audits,
    events,
    setMissing: () => {
      missing = true;
    },
    setStale: () => {
      stale = true;
    },
  };
}

const input = (reason: unknown = "abuse report") => ({
  actorUserId: ADMIN,
  organizationId: ORG,
  reason,
  correlationId: "corr-1",
});

describe("manage organization status (unit)", () => {
  for (const from of ["VERIFIED", "PENDING"]) {
    test(`suspend then reactivate restores ${from} with two history rows and two events`, async () => {
      const s = setup(from);
      const a = await s.svc.suspend(input("  because  "));
      assert.deepEqual(a, {
        organizationId: ORG,
        status: "SUSPENDED",
        aggregateVersion: 4,
      });
      assert.equal(s.org.statusBeforeSuspension, from);
      const b = await s.svc.reactivate(input("cleared"));
      assert.deepEqual(b, {
        organizationId: ORG,
        status: from,
        aggregateVersion: 5,
      });
      assert.equal(s.org.statusBeforeSuspension, null);

      assert.deepEqual(
        s.history.map((h) => [
          h["fromStatus"],
          h["toStatus"],
          h["reason"],
          h["actorUserId"],
        ]),
        [
          [from, "SUSPENDED", "because", ADMIN],
          ["SUSPENDED", from, "cleared", ADMIN],
        ],
      );
      assert.deepEqual(
        s.events.map((e) => e.eventType),
        ["OrganizationSuspended", "OrganizationReactivated"],
      );
      assert.deepEqual(s.events[0]?.payload, {
        organizationId: ORG,
        aggregateVersion: 4,
        previousStatus: from,
      });
      assert.deepEqual(s.events[1]?.payload, {
        organizationId: ORG,
        aggregateVersion: 5,
        restoredStatus: from,
      });
      assert.equal(JSON.stringify(s.events).includes("because"), false);
      assert.deepEqual(
        s.audits.map((a) => a["action"]),
        ["organization.suspend", "organization.reactivate"],
      );
      assert.equal(JSON.stringify(s.audits).includes("because"), false);
    });
  }

  for (const from of ["REJECTED", "SUSPENDED"]) {
    test(`suspend from ${from} is INVALID_STATE_TRANSITION and writes nothing`, async () => {
      const s = setup(from, from === "SUSPENDED" ? "VERIFIED" : null);
      await assert.rejects(s.svc.suspend(input()), {
        code: "INVALID_STATE_TRANSITION",
        status: 409,
      });
      assert.equal(s.history.length + s.events.length + s.audits.length, 0);
    });
  }

  test("reactivate of a non-suspended organization is INVALID_STATE_TRANSITION", async () => {
    const s = setup("VERIFIED");
    await assert.rejects(s.svc.reactivate(input()), {
      code: "INVALID_STATE_TRANSITION",
    });
  });

  test("reactivate with no stored previous status is INVALID_STATE_TRANSITION", async () => {
    const s = setup("SUSPENDED", null);
    await assert.rejects(s.svc.reactivate(input()), {
      code: "INVALID_STATE_TRANSITION",
    });
  });

  for (const reason of ["", "   ", 5, null, {}]) {
    test(`reason ${JSON.stringify(reason) ?? "undefined"} is VALIDATION_FAILED`, async () => {
      const s = setup("VERIFIED");
      await assert.rejects(s.svc.suspend(input(reason)), { status: 400 });
      assert.equal(s.org.status, "VERIFIED");
    });
  }

  test("a very long reason is accepted: no reason length policy is configured", async () => {
    const s = setup("VERIFIED");
    await s.svc.suspend(input("x".repeat(5000)));
    assert.equal((s.history[0]?.["reason"] as string).length, 5000);
  });

  test("missing organization is 404 NOT_FOUND", async () => {
    const s = setup("VERIFIED");
    s.setMissing();
    await assert.rejects(s.svc.suspend(input()), { status: 404 });
  });

  test("a stale version is VERSION_CONFLICT", async () => {
    const s = setup("VERIFIED");
    s.setStale();
    await assert.rejects(s.svc.suspend(input()), { code: "VERSION_CONFLICT" });
  });
});
