import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  parseRuntimeConnection,
  RuntimeConnectionError,
} from "../src/modules/reservation/infrastructure/prisma/client.ts";
import {
  TransactionRetryExhaustedError,
  UnitOfWork,
  isSerializationFailure,
  type TransactionOptions,
  type TransactionalClient,
} from "../src/modules/reservation/infrastructure/prisma/unit-of-work.ts";

interface FakeTx {
  readonly id: number;
}

function fakeClient(failures: readonly unknown[]): {
  client: TransactionalClient<FakeTx>;
  state: { calls: number; options: TransactionOptions[] };
} {
  const state = { calls: 0, options: [] as TransactionOptions[] };
  const client: TransactionalClient<FakeTx> = {
    $transaction: async <T>(
      work: (tx: FakeTx) => Promise<T>,
      options?: TransactionOptions,
    ): Promise<T> => {
      state.calls += 1;
      state.options.push(options ?? {});
      const failure = failures[state.calls - 1];
      if (failure !== undefined) throw failure;
      return work({ id: state.calls });
    },
  };
  return { client, state };
}

const serializationError = (): Error =>
  Object.assign(new Error("conflict"), { code: "40001" });

function build(client: TransactionalClient<FakeTx>, maxAttempts = 3) {
  const delays: number[] = [];
  const uow = new UnitOfWork<{ txId: number }, FakeTx>({
    client,
    factories: {
      repositories: (tx) => ({ txId: tx.id }),
      audit: () => ({ record: () => Promise.resolve() }),
      outbox: () => ({ add: () => Promise.resolve() }),
    },
    retry: { maxAttempts, baseDelayMs: 10, maxDelayMs: 40 },
    sleep: (ms) => {
      delays.push(ms);
      return Promise.resolve();
    },
    random: () => 0,
  });
  return { uow, delays };
}

describe("UnitOfWork", () => {
  it("gives repositories, audit and outbox bound to one Serializable transaction", async () => {
    const { client, state } = fakeClient([]);
    const { uow } = build(client);
    const result = await uow.run((ctx) => {
      assert.equal(typeof ctx.audit.record, "function");
      assert.equal(typeof ctx.outbox.add, "function");
      return Promise.resolve(ctx.repositories.txId);
    });
    assert.equal(result, 1);
    assert.equal(state.options[0]?.isolationLevel, "Serializable");
  });

  it("retries serialization failures with the whole callback on a fresh transaction", async () => {
    const { client, state } = fakeClient([
      serializationError(),
      serializationError(),
    ]);
    const { uow, delays } = build(client);
    const seen: number[] = [];
    const result = await uow.run((ctx) => {
      seen.push(ctx.repositories.txId);
      return Promise.resolve("ok");
    });
    assert.equal(result, "ok");
    assert.equal(state.calls, 3);
    assert.deepEqual(seen, [3]);
    assert.deepEqual(delays, [5, 10]);
  });

  it("stops after the bounded number of attempts", async () => {
    const { client, state } = fakeClient([
      serializationError(),
      serializationError(),
    ]);
    const { uow } = build(client, 2);
    await assert.rejects(
      uow.run(() => Promise.resolve(1)),
      TransactionRetryExhaustedError,
    );
    assert.equal(state.calls, 2);
  });

  it("rethrows other errors immediately without retrying", async () => {
    const boom = new Error("boom");
    const { client, state } = fakeClient([boom]);
    const { uow } = build(client);
    await assert.rejects(
      uow.run(() => Promise.resolve(1)),
      boom,
    );
    assert.equal(state.calls, 1);
  });

  it("runs onCommit callbacks only after commit, and not for a retried attempt", async () => {
    const { client } = fakeClient([serializationError()]);
    const { uow } = build(client);
    const fired: string[] = [];
    await uow.run((ctx) => {
      ctx.onCommit(() => fired.push(`tx${String(ctx.repositories.txId)}`));
      return Promise.resolve();
    });
    assert.deepEqual(fired, ["tx2"]);
  });

  it("does not run onCommit callbacks when the work fails", async () => {
    const { client } = fakeClient([]);
    const { uow } = build(client);
    let fired = false;
    await assert.rejects(
      uow.run((ctx) => {
        ctx.onCommit(() => {
          fired = true;
        });
        return Promise.reject(new Error("fail"));
      }),
    );
    assert.equal(fired, false);
  });
});

describe("isSerializationFailure", () => {
  it("recognises SQLSTATE, Prisma P2034 and driver adapter causes", () => {
    assert.equal(isSerializationFailure({ code: "40P01" }), true);
    assert.equal(isSerializationFailure({ code: "P2034" }), true);
    assert.equal(
      isSerializationFailure({
        meta: { driverAdapterError: { cause: { originalCode: "40001" } } },
      }),
      true,
    );
    assert.equal(
      isSerializationFailure(new Error("x", { cause: { code: "40001" } })),
      true,
    );
  });

  it("rejects unrelated errors", () => {
    assert.equal(isSerializationFailure({ code: "23505" }), false);
    assert.equal(isSerializationFailure("40001"), false);
    assert.equal(isSerializationFailure(undefined), false);
  });
});

describe("parseRuntimeConnection", () => {
  it("accepts the reservation_rt role and strips the schema parameter", () => {
    const parsed = parseRuntimeConnection(
      "postgresql://reservation_rt:pw@localhost:5432/pantryloop?schema=reservation",
    );
    assert.equal(parsed.schema, "reservation");
    assert.ok(!parsed.connectionString.includes("schema="));
  });

  it("refuses the migration role, another role, another schema and malformed URLs", () => {
    for (const url of [
      "postgresql://reservation_mig:pw@localhost/db?schema=reservation",
      "postgresql://matching_rt:pw@localhost/db?schema=reservation",
      "postgresql://reservation_rt:pw@localhost/db?schema=matching",
      "mysql://reservation_rt:pw@localhost/db",
      "not a url",
    ]) {
      assert.throws(() => parseRuntimeConnection(url), RuntimeConnectionError);
    }
  });

  it("never echoes the URL in the error", () => {
    try {
      parseRuntimeConnection(
        "postgresql://reservation_mig:topsecret@localhost/db",
      );
      assert.fail("expected throw");
    } catch (error) {
      assert.ok(error instanceof Error);
      assert.ok(!error.message.includes("topsecret"));
    }
  });
});
