import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import express from "express";
import fc from "fast-check";
import {
  correlationIdMiddleware,
  createLogger,
  errorHandler,
  TestAuthProvider,
} from "@pantryloop/backend-common";
import {
  createResolveAppeal,
  createSubmitAppeal,
  type NoShowAppealTransactionContext,
  type NoShowAppealUnitOfWork,
  type NoShowRecordRow,
} from "../src/modules/reservation/application/no-show-appeal.ts";
import { buildAuditMetadata } from "../src/modules/reservation/infrastructure/audit/audit-writer.ts";
import { createNoShowAppealRouter } from "../src/modules/reservation/presentation/no-show-appeal.router.ts";

// PL-007 task 12.2 unit tests: AC-016, FR-062 to FR-064, PRV-003, PRV-004.

const RESERVATION_ID = "33333333-3333-4333-8333-333333333333";
const DONOR_ORG = "44444444-4444-4444-8444-444444444444";
const NGO_ORG = "22222222-2222-4222-8222-222222222222";
const NGO_USER = "00000000-0000-4000-8000-0000000000a1";
const DONOR_USER = "00000000-0000-4000-8000-0000000000b2";
const ADMIN_USER = "00000000-0000-4000-8000-0000000000c3";
const OUTSIDER = "00000000-0000-4000-8000-0000000000d4";

const RECORDED_AT = new Date("2030-01-01T12:00:00.000Z");
const WINDOW_HOURS = 24;
const WINDOW_END = new Date(RECORDED_AT.getTime() + WINDOW_HOURS * 3_600_000);
const SECRET = "ઉપરની વાત ખોટી છે — secret-statement-🙏";

interface Probe {
  [key: string]: unknown;
  error: { code: string };
}

interface Store {
  record: NoShowRecordRow | null;
  statement: string | null;
  reservationStatus: string;
  resolvedBy: string | null;
  audits: {
    actor: string;
    action: string;
    metadata?: Record<string, unknown>;
  }[];
  denied: string[];
  reads: number;
}

function fakeUnitOfWork(store: Store, hooks: { loseRace: boolean }) {
  const uow: NoShowAppealUnitOfWork = {
    async run<T>(work: (ctx: NoShowAppealTransactionContext) => Promise<T>) {
      store.reads += 1;
      const saved = {
        record: store.record,
        statement: store.statement,
        resolvedBy: store.resolvedBy,
        audits: [...store.audits],
      };
      const ctx: NoShowAppealTransactionContext = {
        repositories: {
          noShows: {
            findByReservation: () => Promise.resolve(store.record),
            submitAppeal: (_a, _id, update) => {
              if (
                hooks.loseRace ||
                store.record === null ||
                store.record.appealStatus !== "PENDING"
              ) {
                return Promise.resolve(0);
              }
              store.record = {
                ...store.record,
                appealStatus: "APPEALED",
                appealedAt: update.appealedAt,
              };
              store.statement = update.appealStatement;
              return Promise.resolve(1);
            },
            resolveAppeal: (_a, _id, outcome, update) => {
              if (
                hooks.loseRace ||
                store.record === null ||
                store.record.appealStatus !== "APPEALED"
              ) {
                return Promise.resolve(0);
              }
              store.record = {
                ...store.record,
                appealStatus: outcome,
                resolvedAt: update.resolvedAt,
              };
              store.resolvedBy = update.resolvedBy;
              return Promise.resolve(1);
            },
          },
        },
        audit: {
          record: (entry) => {
            store.audits.push({
              actor: entry.actor,
              action: entry.action,
              ...(entry.metadata === undefined
                ? {}
                : { metadata: { ...entry.metadata } }),
            });
            return Promise.resolve();
          },
        },
      };
      try {
        return await work(ctx);
      } catch (error) {
        store.record = saved.record;
        store.statement = saved.statement;
        store.resolvedBy = saved.resolvedBy;
        store.audits = saved.audits;
        throw error;
      }
    },
  };
  return uow;
}

interface HarnessOptions {
  appealStatus?: string;
  now?: Date;
  /** `null` leaves the policy unset. */
  windowHours?: number | null;
  loseRace?: boolean;
  noRecord?: boolean;
}

async function harness(options: HarnessOptions = {}) {
  const auth = await TestAuthProvider.create();
  const store: Store = {
    record: options.noRecord
      ? null
      : {
          reservationId: RESERVATION_ID,
          appealStatus: options.appealStatus ?? "PENDING",
          createdAt: RECORDED_AT,
          appealedAt: null,
          resolvedAt: null,
        },
    statement: null,
    reservationStatus: "NO_SHOW",
    resolvedBy: null,
    audits: [],
    denied: [],
    reads: 0,
  };
  const members = new Map<string, string>([
    [NGO_USER, NGO_ORG],
    [DONOR_USER, DONOR_ORG],
  ]);
  const windowHours =
    options.windowHours === undefined ? WINDOW_HOURS : options.windowHours;
  const deps = {
    unitOfWork: fakeUnitOfWork(store, { loseRace: options.loseRace === true }),
    noShowAppealWindowHours: windowHours ?? undefined,
    now: () => options.now ?? new Date(RECORDED_AT.getTime() + 3_600_000),
  };
  const app = express();
  app.use(correlationIdMiddleware());
  app.use(
    createNoShowAppealRouter({
      auth: {
        authProvider: auth,
        accounts: {
          getAccountContext: (userId: string) =>
            Promise.resolve({
              accountStatus: "ACTIVE" as const,
              platformRoles:
                userId === ADMIN_USER ? ["PLATFORM_ADMIN" as const] : [],
            }),
        },
      },
      scope: {
        reservations: {
          findParties: (id: string) =>
            Promise.resolve(
              id === RESERVATION_ID
                ? {
                    reservationId: RESERVATION_ID,
                    ngoOrganizationId: NGO_ORG,
                    donorOrganizationId: DONOR_ORG,
                  }
                : null,
            ),
        },
        organizations: {
          checkMembership: (organizationId: string, userId: string) =>
            Promise.resolve({
              active: members.get(userId) === organizationId,
              role: null,
            } as never),
        },
        audit: {
          record: (entry) => {
            store.denied.push(entry.action);
            return Promise.resolve();
          },
        },
      },
      submitAppeal: createSubmitAppeal(deps),
      resolveAppeal: createResolveAppeal(deps),
    }),
  );
  app.use(
    errorHandler(
      createLogger({
        service: "reservation-service",
        level: "error",
        write: () => undefined,
      }),
    ),
  );
  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const { port } = server.address() as AddressInfo;
  const post = async (
    path: "appeal" | "resolve",
    user: string,
    body: unknown,
  ) => {
    const res = await fetch(
      `http://127.0.0.1:${port}/api/v1/reservations/${RESERVATION_ID}/no-show/${path}`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${await auth.issueToken({ sub: user })}`,
        },
        body: JSON.stringify(body),
      },
    );
    return {
      status: res.status,
      cacheControl: res.headers.get("cache-control"),
      text: await res.text(),
    };
  };
  const json = (text: string) => JSON.parse(text) as Probe;
  return {
    store,
    json,
    appeal: (user: string, body: unknown) => post("appeal", user, body),
    resolve: (user: string, body: unknown) => post("resolve", user, body),
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}

test("AC-016: the NGO appeals within the window; statement stored, never in audit or response, no-store", async () => {
  const h = await harness();
  try {
    const r = await h.appeal(NGO_USER, { statement: SECRET });
    assert.equal(r.status, 200);
    assert.equal(r.cacheControl, "no-store");
    const body = h.json(r.text);
    assert.equal(body["appealStatus"], "APPEALED");
    assert.equal(h.store.statement, SECRET);
    assert.ok(!r.text.includes("secret-statement"));
    assert.deepEqual(
      h.store.audits.map((a) => [a.actor, a.action]),
      [[NGO_USER, "reservation.appeal"]],
    );
    assert.ok(!JSON.stringify(h.store.audits).includes("secret-statement"));
    assert.equal(h.store.reservationStatus, "NO_SHOW");
  } finally {
    await h.close();
  }
});

test("FR-062: the window end is inclusive and one millisecond later is 409", async () => {
  const onTime = await harness({ now: WINDOW_END });
  try {
    assert.equal(
      (await onTime.appeal(NGO_USER, { statement: "ok" })).status,
      200,
    );
  } finally {
    await onTime.close();
  }
  const late = await harness({ now: new Date(WINDOW_END.getTime() + 1) });
  try {
    const r = await late.appeal(NGO_USER, { statement: "late" });
    assert.equal(r.status, 409);
    assert.equal(late.json(r.text).error.code, "INVALID_STATE_TRANSITION");
    assert.equal(r.cacheControl, "no-store");
    assert.equal(late.store.record?.appealStatus, "PENDING");
    assert.equal(late.store.statement, null);
    assert.equal(late.store.audits.length, 0);
  } finally {
    await late.close();
  }
});

test("FR-064: an unset appeal window is 503 POLICY_NOT_CONFIGURED with no read and no write", async () => {
  const h = await harness({ windowHours: null });
  try {
    const r = await h.appeal(NGO_USER, { statement: "x" });
    assert.equal(r.status, 503);
    assert.equal(h.json(r.text).error.code, "POLICY_NOT_CONFIGURED");
    assert.equal(r.cacheControl, "no-store");
    assert.equal(h.store.reads, 0);
    assert.equal(h.store.statement, null);
  } finally {
    await h.close();
  }
});

test("Property 19: missing appeal policy fails closed for arbitrary valid statements", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc
        .string({ minLength: 1, maxLength: 200 })
        .filter((value) => value.trim().length > 0),
      async (statement) => {
        const h = await harness({ windowHours: null });
        try {
          const result = await h.appeal(NGO_USER, { statement });
          assert.equal(result.status, 503);
          assert.equal(h.json(result.text).error.code, "POLICY_NOT_CONFIGURED");
          assert.equal(h.store.reads, 0);
          assert.equal(h.store.record?.appealStatus, "PENDING");
          assert.equal(h.store.statement, null);
          assert.equal(h.store.audits.length, 0);
        } finally {
          await h.close();
        }
      },
    ),
    { numRuns: 4 },
  );
});

test("only the recorded-against NGO may appeal: donor and Platform_Admin 403, outsider 404", async () => {
  const h = await harness();
  try {
    assert.equal((await h.appeal(DONOR_USER, { statement: "x" })).status, 403);
    assert.equal((await h.appeal(ADMIN_USER, { statement: "x" })).status, 403);
    assert.equal((await h.appeal(OUTSIDER, { statement: "x" })).status, 404);
    assert.deepEqual(h.store.denied, ["access.denied"]);
    assert.equal(h.store.record?.appealStatus, "PENDING");
    assert.equal(h.store.audits.length, 0);
  } finally {
    await h.close();
  }
});

test("a second appeal, an appeal after resolution and a lost race are 409; no record is 404", async () => {
  for (const appealStatus of ["APPEALED", "UPHELD", "OVERTURNED"]) {
    const h = await harness({ appealStatus });
    try {
      const r = await h.appeal(NGO_USER, { statement: "again" });
      assert.equal(r.status, 409, appealStatus);
      assert.equal(h.store.audits.length, 0);
    } finally {
      await h.close();
    }
  }
  const race = await harness({ loseRace: true });
  try {
    const r = await race.appeal(NGO_USER, { statement: "x" });
    assert.equal(r.status, 409);
    assert.equal(race.store.audits.length, 0);
  } finally {
    await race.close();
  }
  const none = await harness({ noRecord: true });
  try {
    assert.equal((await none.appeal(NGO_USER, { statement: "x" })).status, 404);
  } finally {
    await none.close();
  }
});

test("FR-063: Platform_Admin upholds or overturns; reservation status stays NO_SHOW; decision audited", async () => {
  for (const [decision, expected] of [
    ["uphold", "UPHELD"],
    ["overturn", "OVERTURNED"],
  ] as const) {
    const h = await harness({ appealStatus: "APPEALED" });
    try {
      const r = await h.resolve(ADMIN_USER, { decision });
      assert.equal(r.status, 200);
      assert.equal(r.cacheControl, "no-store");
      assert.equal(h.json(r.text)["appealStatus"], expected);
      assert.equal(h.store.record?.appealStatus, expected);
      assert.equal(h.store.resolvedBy, ADMIN_USER);
      assert.equal(h.store.reservationStatus, "NO_SHOW");
      assert.deepEqual(
        h.store.audits.map((a) => [
          a.actor,
          a.action,
          a.metadata?.["appealStatus"],
        ]),
        [[ADMIN_USER, "reservation.appeal_resolve", expected]],
      );
    } finally {
      await h.close();
    }
  }
});

test("Property 18: every generated terminal appeal decision preserves NO_SHOW", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom("uphold", "overturn"),
      async (decision) => {
        const h = await harness({ appealStatus: "APPEALED" });
        try {
          const result = await h.resolve(ADMIN_USER, { decision });
          assert.equal(result.status, 200);
          assert.equal(h.store.reservationStatus, "NO_SHOW");
          assert.equal(
            h.store.record?.appealStatus,
            decision === "uphold" ? "UPHELD" : "OVERTURNED",
          );
          assert.equal(h.store.audits.length, 1);
        } finally {
          await h.close();
        }
      },
    ),
    { numRuns: 4 },
  );
});

test("resolve is refused for NGO and donor (403), outsiders (404), unappealed, resolved and raced records (409), bad bodies (400)", async () => {
  const h = await harness({ appealStatus: "APPEALED" });
  try {
    assert.equal(
      (await h.resolve(NGO_USER, { decision: "uphold" })).status,
      403,
    );
    assert.equal(
      (await h.resolve(DONOR_USER, { decision: "uphold" })).status,
      403,
    );
    assert.equal(
      (await h.resolve(OUTSIDER, { decision: "uphold" })).status,
      404,
    );
    for (const body of [
      {},
      { decision: "maybe" },
      { decision: "uphold", x: 1 },
    ]) {
      const r = await h.resolve(ADMIN_USER, body);
      assert.equal(r.status, 400);
      assert.equal(h.json(r.text).error.code, "VALIDATION_FAILED");
    }
    assert.equal(h.store.record?.appealStatus, "APPEALED");
    assert.equal(h.store.audits.length, 0);
  } finally {
    await h.close();
  }
  for (const appealStatus of ["PENDING", "UPHELD", "OVERTURNED"]) {
    const s = await harness({ appealStatus });
    try {
      assert.equal(
        (await s.resolve(ADMIN_USER, { decision: "overturn" })).status,
        409,
        appealStatus,
      );
    } finally {
      await s.close();
    }
  }
  const race = await harness({ appealStatus: "APPEALED", loseRace: true });
  try {
    assert.equal(
      (await race.resolve(ADMIN_USER, { decision: "uphold" })).status,
      409,
    );
    assert.equal(race.store.audits.length, 0);
  } finally {
    await race.close();
  }
});

test("appeal bodies: missing, blank, oversize and extra-field statements are 400 and change nothing", async () => {
  const h = await harness();
  try {
    for (const body of [
      {},
      { statement: "  " },
      { statement: "x".repeat(2001) },
      { statement: "ok", extra: 1 },
    ]) {
      const r = await h.appeal(NGO_USER, body);
      assert.equal(r.status, 400);
      assert.ok(!r.text.includes("xxxx"));
    }
    assert.equal(h.store.record?.appealStatus, "PENDING");
  } finally {
    await h.close();
  }
});

test("the audit writer allowlist drops a statement even if a caller passes one", () => {
  for (const action of ["reservation.appeal", "reservation.appeal_resolve"]) {
    const metadata = buildAuditMetadata(action, {
      reservationId: RESERVATION_ID,
      appealStatus: "APPEALED",
      appealStatement: SECRET,
      statement: SECRET,
    });
    assert.deepEqual(metadata, {
      reservationId: RESERVATION_ID,
      appealStatus: "APPEALED",
    });
  }
});
