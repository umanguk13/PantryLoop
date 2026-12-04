import assert from "node:assert/strict";
import { test } from "node:test";
import {
  parseRuntimeConnection,
  RuntimeConnectionError,
} from "../src/modules/fulfillment/infrastructure/prisma/client.ts";
import {
  isSerializationFailure,
  UnitOfWork,
  type TransactionalClient,
} from "../src/modules/fulfillment/infrastructure/prisma/unit-of-work.ts";

test("runtime connection rejects migration credentials and other schemas without echoing credentials", () => {
  for (const url of [
    "invalid",
    "postgresql://fulfillment_mig:private@localhost/db?schema=fulfillment",
    "postgresql://fulfillment_rt:private@localhost/db?schema=organization",
    "https://fulfillment_rt:private@localhost/db",
  ]) {
    assert.throws(
      () => parseRuntimeConnection(url),
      (error: unknown) =>
        error instanceof RuntimeConnectionError &&
        !error.message.includes("private"),
    );
  }
  assert.deepEqual(
    parseRuntimeConnection(
      "postgresql://fulfillment_rt:synthetic@localhost/db?schema=fulfillment",
    ),
    {
      connectionString: "postgresql://fulfillment_rt:synthetic@localhost/db",
      schema: "fulfillment",
    },
  );
});

test("unit of work retries only serialization failures with fresh transaction-bound collaborators", async () => {
  const attempts: number[] = [];
  const sleeps: number[] = [];
  let sequence = 0;
  const client: TransactionalClient<{ id: number }> = {
    async $transaction(work, options) {
      assert.equal(options.isolationLevel, "Serializable");
      sequence += 1;
      return work({ id: sequence });
    },
  };
  const unit = new UnitOfWork({
    client,
    logger: { warn: () => undefined },
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    factories: {
      repositories: (tx) => ({ transactionId: tx.id }),
      audit: (tx) => ({
        async record() {
          assert.equal(tx.id, sequence);
        },
      }),
      outbox: (tx) => ({
        async add() {
          assert.equal(tx.id, sequence);
        },
      }),
    },
  });
  const result = await unit.run(async ({ tx, repositories }) => {
    attempts.push(tx.id);
    assert.equal(repositories.transactionId, tx.id);
    if (tx.id < 3) throw { code: "P2034" };
    return "committed";
  });
  assert.equal(result, "committed");
  assert.deepEqual(attempts, [1, 2, 3]);
  assert.deepEqual(sleeps, [10, 20]);
});

test("unit of work never retries domain errors and bounds conflict retries", async () => {
  for (const failure of [
    new Error("domain failure"),
    { meta: { driverAdapterError: { cause: { originalCode: "40001" } } } },
  ]) {
    let attempts = 0;
    const unit = new UnitOfWork({
      client: {
        async $transaction() {
          attempts += 1;
          throw failure;
        },
      },
      logger: { warn: () => undefined },
      sleep: async () => undefined,
      factories: {
        repositories: () => ({}),
        audit: () => ({ record: async () => undefined }),
        outbox: () => ({ add: async () => undefined }),
      },
    });
    await assert.rejects(
      unit.run(async () => "unused"),
      (error: unknown) => error === failure,
    );
    assert.equal(attempts, isSerializationFailure(failure) ? 3 : 1);
  }
});
