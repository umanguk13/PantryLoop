import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  assertRuntimeDatabaseUrl,
  DatabaseConfigError,
  type PrismaClient,
} from "../src/modules/organization/infrastructure/prisma/client.ts";
import {
  createUnitOfWork,
  isRetryableTransactionError,
  UnitOfWorkUnavailableError,
  type UnitOfWorkFactories,
} from "../src/modules/organization/infrastructure/prisma/unit-of-work.ts";

type TxFn = (tx: unknown) => Promise<unknown>;

/** Minimal stand-in exposing the one method the unit of work uses; commit = fn resolves. */
const fakeClient = (): { client: PrismaClient; calls: { count: number } } => {
  const calls = { count: 0 };
  const client = {
    $transaction: async (fn: TxFn) => {
      calls.count += 1;
      return fn({});
    },
  } as unknown as PrismaClient;
  return { client, calls };
};

const factories: UnitOfWorkFactories<{ name: string }> = {
  createRepositories: () => ({ name: "repos" }),
  createAuditWriter: () => ({ record: async () => undefined }),
  createOutboxWriter: () => ({ add: async () => undefined }),
};

const conflict = Object.assign(new Error("conflict"), { code: "P2034" });
const noSleep = async (): Promise<void> => undefined;

describe("unit of work", () => {
  it("gives the callback repositories, audit and outbox, and runs onCommit after commit", async () => {
    const { client } = fakeClient();
    const uow = createUnitOfWork(client, factories, { sleep: noSleep });
    const order: string[] = [];
    const result = await uow.run(async (ctx) => {
      ctx.tx.onCommit(() => order.push("commit"));
      order.push("work");
      return ctx.repositories.name;
    });
    assert.equal(result, "repos");
    assert.deepEqual(order, ["work", "commit"]);
  });

  it("retries a serialization failure and then succeeds", async () => {
    const { client, calls } = fakeClient();
    const original = client.$transaction.bind(client) as unknown as (
      fn: TxFn,
    ) => Promise<unknown>;
    let failures = 2;
    (client as unknown as { $transaction: unknown }).$transaction = async (
      fn: TxFn,
    ) => {
      if (failures > 0) {
        failures -= 1;
        calls.count += 1;
        throw conflict;
      }
      return original(fn);
    };
    const uow = createUnitOfWork(client, factories, {
      maxAttempts: 3,
      sleep: noSleep,
    });
    assert.equal(await uow.run(async () => "ok"), "ok");
    assert.equal(calls.count, 3);
  });

  it("stops after the bounded attempts with UnitOfWorkUnavailableError", async () => {
    const { client } = fakeClient();
    let attempts = 0;
    (client as unknown as { $transaction: unknown }).$transaction =
      async () => {
        attempts += 1;
        throw Object.assign(new Error("x"), { code: "40001" });
      };
    const uow = createUnitOfWork(client, factories, {
      maxAttempts: 3,
      sleep: noSleep,
    });
    await assert.rejects(
      uow.run(async () => 1),
      UnitOfWorkUnavailableError,
    );
    assert.equal(attempts, 3);
  });

  it("does not retry other errors and skips onCommit on failure", async () => {
    const { client, calls } = fakeClient();
    const uow = createUnitOfWork(client, factories, { sleep: noSleep });
    let committed = false;
    await assert.rejects(
      uow.run(async (ctx) => {
        ctx.tx.onCommit(() => {
          committed = true;
        });
        throw new Error("domain failure");
      }),
      /domain failure/,
    );
    assert.equal(calls.count, 1);
    assert.equal(committed, false);
  });

  it("classifies retryable errors", () => {
    assert.equal(isRetryableTransactionError(conflict), true);
    assert.equal(
      isRetryableTransactionError({
        meta: { driverAdapterError: { cause: { originalCode: "40P01" } } },
      }),
      true,
    );
    assert.equal(
      isRetryableTransactionError(
        Object.assign(new Error("d"), { code: "P2002" }),
      ),
      false,
    );
  });
});

describe("runtime database url", () => {
  it("accepts the runtime role and rejects missing, malformed and migration-role URLs", () => {
    const ok =
      "postgresql://organization_rt:pw@localhost:5432/db?schema=organization";
    assert.equal(assertRuntimeDatabaseUrl(ok), ok);
    assert.throws(
      () => assertRuntimeDatabaseUrl(undefined),
      DatabaseConfigError,
    );
    assert.throws(
      () => assertRuntimeDatabaseUrl("not a url"),
      DatabaseConfigError,
    );
    assert.throws(
      () =>
        assertRuntimeDatabaseUrl(
          "postgresql://organization_mig:pw@localhost/db",
        ),
      (error: Error) =>
        error instanceof DatabaseConfigError && !error.message.includes("pw"),
    );
  });
});
