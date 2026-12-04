// PL-006 task 4.1: unit of work retry and context, runtime connection guard. No database needed.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  RuntimeConnectionError,
  parseRuntimeConnection,
} from "../../src/modules/matching/infrastructure/prisma/client.ts";
import {
  TransactionRetryExhaustedError,
  UnitOfWork,
  isSerializationFailure,
  type InboxPort,
  type SqlTransaction,
  type TransactionalClient,
} from "../../src/modules/matching/infrastructure/prisma/unit-of-work.ts";
import {
  polygonWkt,
  InvalidServiceAreaError,
} from "../../src/modules/matching/infrastructure/prisma/ngo-projection.repository.ts";
import {
  UnknownAuditActionError,
  buildAuditMetadata,
} from "../../src/modules/matching/infrastructure/audit/audit-writer.ts";

const fakeTx: SqlTransaction = {
  $queryRaw: () => Promise.resolve([] as never),
};
const inbox: InboxPort = {
  hasProcessed: () => Promise.resolve(false),
  claim: () => Promise.resolve(true),
};

function makeUow(
  client: TransactionalClient<SqlTransaction>,
  sleeps: number[] = [],
): UnitOfWork<{ marker: string }, SqlTransaction> {
  return new UnitOfWork({
    client,
    factories: {
      repositories: () => ({ marker: "repos" }),
      audit: () => ({ record: () => Promise.resolve() }),
      outbox: () => ({ add: () => Promise.resolve() }),
      inbox: () => inbox,
    },
    retry: { maxAttempts: 3, baseDelayMs: 10, maxDelayMs: 40 },
    sleep: (ms) => {
      sleeps.push(ms);
      return Promise.resolve();
    },
    random: () => 0,
  });
}

const serializationError = (): Error =>
  Object.assign(new Error("conflict"), { code: "P2034" });

describe("UnitOfWork", () => {
  test("gives the work the repositories, audit, outbox and inbox on one transaction", async () => {
    const uow = makeUow({ $transaction: (work) => work(fakeTx) });
    const seen = await uow.run((ctx) =>
      Promise.resolve({
        tx: ctx.tx === fakeTx,
        repos: ctx.repositories.marker,
        inbox: ctx.inbox === inbox,
        audit: typeof ctx.audit.record,
        outbox: typeof ctx.outbox.add,
      }),
    );
    assert.deepEqual(seen, {
      tx: true,
      repos: "repos",
      inbox: true,
      audit: "function",
      outbox: "function",
    });
  });

  test("retries a serialization failure with bounded backoff and then succeeds", async () => {
    let attempts = 0;
    const sleeps: number[] = [];
    const uow = makeUow(
      {
        $transaction: (work) => {
          attempts += 1;
          return attempts < 3
            ? Promise.reject(serializationError())
            : work(fakeTx);
        },
      },
      sleeps,
    );
    assert.equal(await uow.run(() => Promise.resolve("done")), "done");
    assert.equal(attempts, 3);
    assert.deepEqual(sleeps, [5, 10], "half of 10 and 20 with zero jitter");
  });

  test("gives up after maxAttempts with TransactionRetryExhaustedError", async () => {
    let attempts = 0;
    const uow = makeUow({
      $transaction: () => {
        attempts += 1;
        return Promise.reject(serializationError());
      },
    });
    await assert.rejects(
      uow.run(() => Promise.resolve(1)),
      TransactionRetryExhaustedError,
    );
    assert.equal(attempts, 3);
  });

  test("any other error is rethrown at once without a retry", async () => {
    let attempts = 0;
    const uow = makeUow({
      $transaction: () => {
        attempts += 1;
        return Promise.reject(new Error("boom"));
      },
    });
    await assert.rejects(
      uow.run(() => Promise.resolve(1)),
      /boom/,
    );
    assert.equal(attempts, 1);
  });

  test("onCommit callbacks run once after commit and are discarded on a retried attempt", async () => {
    const calls: string[] = [];
    let attempts = 0;
    const uow = makeUow({
      $transaction: (work) => {
        attempts += 1;
        return work(fakeTx).then((value) => {
          if (attempts === 1) throw serializationError();
          return value;
        });
      },
    });
    await uow.run((ctx) => {
      ctx.onCommit(() => calls.push(`attempt-${String(attempts)}`));
      return Promise.resolve();
    });
    assert.deepEqual(calls, ["attempt-2"]);
  });

  test("detects serialization failures by SQLSTATE and by nested cause", () => {
    assert.equal(
      isSerializationFailure(Object.assign(new Error("x"), { code: "40001" })),
      true,
    );
    assert.equal(
      isSerializationFailure(Object.assign(new Error("x"), { code: "40P01" })),
      true,
    );
    assert.equal(
      isSerializationFailure(new Error("x", { cause: { code: "P2034" } })),
      true,
    );
    assert.equal(
      isSerializationFailure(Object.assign(new Error("x"), { code: "23505" })),
      false,
    );
    assert.equal(isSerializationFailure("nope"), false);
  });
});

describe("parseRuntimeConnection", () => {
  test("accepts the runtime role on schema matching and strips the schema parameter", () => {
    const parsed = parseRuntimeConnection(
      "postgresql://matching_rt:secret@localhost:5432/pantryloop?schema=matching",
    );
    assert.equal(parsed.schema, "matching");
    assert.ok(!parsed.connectionString.includes("schema="));
  });

  test("refuses the migration role, another schema and a bad URL, without echoing credentials", () => {
    for (const url of [
      "postgresql://matching_mig:topsecret@localhost:5432/pantryloop?schema=matching",
      "postgresql://donation_rt:topsecret@localhost:5432/pantryloop?schema=matching",
      "postgresql://matching_rt:topsecret@localhost:5432/pantryloop?schema=donation",
      "mysql://matching_rt:topsecret@localhost/x",
      "not a url topsecret",
    ]) {
      assert.throws(
        () => parseRuntimeConnection(url),
        (error: unknown) =>
          error instanceof RuntimeConnectionError &&
          !error.message.includes("topsecret"),
        url,
      );
    }
  });
});

describe("polygonWkt", () => {
  test("closes the ring and writes longitude first", () => {
    assert.equal(
      polygonWkt([
        { lat: 20, lng: 30 },
        { lat: 20, lng: 31 },
        { lat: 21, lng: 31 },
      ]),
      "POLYGON((30 20, 31 20, 31 21, 30 20))",
    );
  });

  test("rejects short rings and out-of-range or non-finite vertices", () => {
    for (const vertices of [
      [{ lat: 1, lng: 1 }],
      [
        { lat: 1, lng: 1 },
        { lat: 2, lng: 2 },
        { lat: 91, lng: 3 },
      ],
      [
        { lat: 1, lng: 1 },
        { lat: 2, lng: 2 },
        { lat: 3, lng: Number.POSITIVE_INFINITY },
      ],
    ]) {
      assert.throws(() => polygonWkt(vertices), InvalidServiceAreaError);
    }
  });
});

describe("buildAuditMetadata", () => {
  test("keeps only allowlisted scalar fields", () => {
    assert.deepEqual(
      buildAuditMetadata("POLICY_VERSION_CREATED", {
        policyVersionId: "p1",
        address: "somewhere",
        nested: { a: 1 },
      }),
      { policyVersionId: "p1" },
    );
  });

  test("drops a non-scalar value of an allowlisted key", () => {
    assert.deepEqual(
      buildAuditMetadata("POLICY_VERSION_CREATED", {
        policyVersionId: { a: 1 },
      }),
      {},
    );
  });

  test("throws for an action that is not allowlisted", () => {
    assert.throws(
      () => buildAuditMetadata("OTHER", {}),
      UnknownAuditActionError,
    );
  });
});
