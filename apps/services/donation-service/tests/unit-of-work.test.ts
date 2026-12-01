import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import {
  DEFAULT_RETRY_POLICY,
  TransactionRetryExhaustedError,
  UnitOfWork,
  isSerializationFailure,
  withRowLock,
  type SqlTransaction,
  type TransactionOptions,
  type TransactionalClient,
  type UnitOfWorkFactories,
} from "../src/modules/donation/infrastructure/prisma/unit-of-work.ts";

class FakeTx implements SqlTransaction {
  readonly statements: string[] = [];
  readonly boundValues: unknown[][] = [];
  rows: unknown[] = [];
  async $queryRaw<T = unknown>(
    query: TemplateStringsArray,
    ...values: unknown[]
  ): Promise<T> {
    this.statements.push(query.join("?"));
    this.boundValues.push(values);
    return this.rows as T;
  }
}

class FakeClient implements TransactionalClient<FakeTx> {
  transactions = 0;
  lastOptions: TransactionOptions | undefined;
  private readonly outcomes: (() => void)[];
  constructor(outcomes: (() => void)[] = []) {
    this.outcomes = outcomes;
  }
  async $transaction<T>(
    work: (tx: FakeTx) => Promise<T>,
    options?: TransactionOptions,
  ): Promise<T> {
    this.transactions += 1;
    this.lastOptions = options;
    this.outcomes.shift()?.();
    return work(new FakeTx());
  }
}

const serializationError = (): Error =>
  Object.assign(new Error("could not serialize"), { code: "P2034" });

const factories: UnitOfWorkFactories<{ kind: "repos" }, FakeTx> = {
  repositories: () => ({ kind: "repos" }),
  audit: () => ({ record: async () => undefined }),
  outbox: () => ({ add: async () => undefined }),
};

const build = (
  client: FakeClient,
  extra: Partial<
    ConstructorParameters<typeof UnitOfWork<{ kind: "repos" }, FakeTx>>[0]
  > = {},
  delays: number[] = [],
) =>
  new UnitOfWork({
    client,
    factories,
    sleep: async (ms) => {
      delays.push(ms);
    },
    random: () => 1 - Number.EPSILON,
    ...extra,
  });

test("gives the work repositories, audit writer and outbox writer, and returns its result", async () => {
  const uow = build(new FakeClient());
  const result = await uow.run(async (ctx) => {
    assert.equal(ctx.repositories.kind, "repos");
    assert.equal(typeof ctx.audit.record, "function");
    assert.equal(typeof ctx.outbox.add, "function");
    return 42;
  });
  assert.equal(result, 42);
});

test("retries a serialization failure and then succeeds", async () => {
  const client = new FakeClient([
    () => {
      throw serializationError();
    },
  ]);
  const delays: number[] = [];
  let runs = 0;
  const result = await build(client, {}, delays).run(async () => {
    runs += 1;
    return "ok";
  });
  assert.equal(result, "ok");
  assert.equal(client.transactions, 2);
  assert.equal(runs, 1);
  assert.equal(delays.length, 1);
});

test("stops after maxAttempts and throws a retry-exhausted error with the cause", async () => {
  const client = new FakeClient([
    () => {
      throw serializationError();
    },
    () => {
      throw serializationError();
    },
    () => {
      throw serializationError();
    },
    () => {
      throw serializationError();
    },
  ]);
  const delays: number[] = [];
  const uow = build(
    client,
    { retry: { maxAttempts: 3, baseDelayMs: 10, maxDelayMs: 25 } },
    delays,
  );
  await assert.rejects(
    uow.run(async () => "never"),
    (error: unknown) =>
      error instanceof TransactionRetryExhaustedError &&
      error.attempts === 3 &&
      error.cause instanceof Error,
  );
  assert.equal(client.transactions, 3);
  assert.deepEqual(delays, [10, 20]);
});

test("backoff is capped at maxDelayMs", async () => {
  const client = new FakeClient(
    Array.from({ length: 5 }, () => () => {
      throw serializationError();
    }),
  );
  const delays: number[] = [];
  const uow = build(
    client,
    { retry: { maxAttempts: 5, baseDelayMs: 10, maxDelayMs: 25 } },
    delays,
  );
  await assert.rejects(
    uow.run(async () => 1),
    TransactionRetryExhaustedError,
  );
  assert.deepEqual(delays, [10, 20, 25, 25]);
});

test("a serialization failure thrown by the work itself is retried", async () => {
  const client = new FakeClient();
  let calls = 0;
  const result = await build(client).run(async () => {
    calls += 1;
    if (calls === 1) throw Object.assign(new Error("x"), { code: "40001" });
    return calls;
  });
  assert.equal(result, 2);
  assert.equal(client.transactions, 2);
});

test("other errors are not retried and are rethrown unchanged", async () => {
  const client = new FakeClient();
  const boom = new Error("boom");
  await assert.rejects(
    build(client).run(async () => {
      throw boom;
    }),
    (e) => e === boom,
  );
  assert.equal(client.transactions, 1);
});

test("onCommit callbacks run once after commit and not for a retried attempt", async () => {
  const client = new FakeClient();
  const fired: number[] = [];
  let attempt = 0;
  await build(client).run(async (ctx) => {
    attempt += 1;
    const mine = attempt;
    ctx.onCommit(() => fired.push(mine));
    if (attempt === 1) throw serializationError();
  });
  assert.deepEqual(fired, [2]);
});

test("onCommit callbacks do not run when the work throws", async () => {
  let fired = false;
  await assert.rejects(
    build(new FakeClient()).run(async (ctx) => {
      ctx.onCommit(() => {
        fired = true;
      });
      throw new Error("rollback");
    }),
  );
  assert.equal(fired, false);
});

test("a throwing onCommit callback does not fail the committed work", async () => {
  const seen: unknown[] = [];
  const result = await build(new FakeClient(), {
    onCommitCallbackError: (e) => seen.push(e),
  }).run(async (ctx) => {
    ctx.onCommit(() => {
      throw new Error("late");
    });
    return "done";
  });
  assert.equal(result, "done");
  assert.equal(seen.length, 1);
});

test("isolation level and timeout are passed to the client", async () => {
  const client = new FakeClient();
  await build(client, { isolationLevel: "Serializable", timeoutMs: 5000 }).run(
    async () => 0,
  );
  assert.deepEqual(client.lastOptions, {
    isolationLevel: "Serializable",
    timeout: 5000,
  });
});

test("rejects a maxAttempts below 1", () => {
  assert.throws(
    () =>
      build(new FakeClient(), {
        retry: { ...DEFAULT_RETRY_POLICY, maxAttempts: 0 },
      }),
    RangeError,
  );
});

test("isSerializationFailure recognises Prisma, SQLSTATE and nested driver errors only", () => {
  assert.equal(isSerializationFailure({ code: "P2034" }), true);
  assert.equal(isSerializationFailure({ code: "40001" }), true);
  assert.equal(isSerializationFailure({ code: "40P01" }), true);
  assert.equal(
    isSerializationFailure({ code: "P2010", meta: { code: "40001" } }),
    true,
  );
  assert.equal(
    isSerializationFailure(new Error("x", { cause: { code: "40001" } })),
    true,
  );
  assert.equal(
    isSerializationFailure({
      meta: { driverAdapterError: { cause: { originalCode: "40001" } } },
    }),
    true,
  );
  assert.equal(isSerializationFailure({ code: "23505" }), false);
  assert.equal(isSerializationFailure(new Error("40001")), false);
  assert.equal(isSerializationFailure(undefined), false);
  assert.equal(isSerializationFailure("40001"), false);
});

// Feature: pl-004-donation-management, infrastructure: bounded retry never exceeds maxAttempts
test("property: transactions attempted equals min(failures + 1, maxAttempts)", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.integer({ min: 1, max: 6 }),
      fc.integer({ min: 0, max: 8 }),
      async (maxAttempts, failures) => {
        const client = new FakeClient(
          Array.from({ length: failures }, () => () => {
            throw serializationError();
          }),
        );
        const uow = build(client, {
          retry: { maxAttempts, baseDelayMs: 1, maxDelayMs: 4 },
        });
        const outcome = await uow
          .run(async () => "ok")
          .then(
            () => "ok",
            () => "exhausted",
          );
        assert.equal(client.transactions, Math.min(failures + 1, maxAttempts));
        assert.equal(outcome, failures < maxAttempts ? "ok" : "exhausted");
      },
    ),
    { numRuns: 100 },
  );
});

test("withRowLock issues SELECT ... FOR UPDATE with the id bound as a parameter", async () => {
  const tx = new FakeTx();
  tx.rows = [{ id: "d1", aggregate_version: 7 }];
  const injected = "x'; DROP TABLE donation; --";
  const locked = await withRowLock(tx, injected, async (row) => row);
  assert.deepEqual(locked, { id: "d1", aggregateVersion: 7 });
  const sql = tx.statements[0] ?? "";
  assert.match(sql, /FOR UPDATE/);
  assert.match(sql, /"donation"\."donation"/);
  assert.ok(!sql.includes("DROP TABLE"));
  assert.deepEqual(tx.boundValues[0], [injected]);
});

test("withRowLock passes null for a missing row", async () => {
  const tx = new FakeTx();
  assert.equal(await withRowLock(tx, "missing", async (row) => row), null);
});

test("the context lockDonation uses the transaction of the current attempt", async () => {
  const client = new FakeClient();
  const result = await build(client).run((ctx) => ctx.lockDonation("d1"));
  assert.equal(result, null);
});
