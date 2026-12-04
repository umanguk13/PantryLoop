import { describe, expect, test } from "vitest";
import fc from "fast-check";
import {
  NO_REFRESH_LOCK,
  createWebRefreshLock,
  type LockManagerLike,
} from "./index.ts";

// Validates: Requirements 16.6, 16.8

/** In-memory Web Locks double: one holder per name, FIFO waiters. */
function fakeLockManager(): LockManagerLike & { requested: string[] } {
  const tails = new Map<string, Promise<unknown>>();
  const manager = {
    requested: [] as string[],
    request<T>(name: string, callback: () => Promise<T>): Promise<T> {
      manager.requested.push(name);
      const previous = tails.get(name) ?? Promise.resolve();
      const run = previous.then(callback, callback);
      tails.set(
        name,
        run.catch(() => undefined),
      );
      return run;
    },
  };
  return manager;
}

describe("createWebRefreshLock with Web Locks", () => {
  test("serializes tasks that share a lock name, so two tabs cannot overlap", async () => {
    const locks = fakeLockManager();
    const tabA = createWebRefreshLock({ locks });
    const tabB = createWebRefreshLock({ locks });
    let running = 0;
    let maxRunning = 0;
    const task = async (): Promise<string> => {
      running += 1;
      maxRunning = Math.max(maxRunning, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running -= 1;
      return "done";
    };
    const results = await Promise.all([
      tabA.run("l", task),
      tabB.run("l", task),
      tabA.run("l", task),
    ]);
    expect(results).toEqual(["done", "done", "done"]);
    expect(maxRunning).toBe(1);
    expect(locks.requested).toEqual(["l", "l", "l"]);
  });

  test("a failure of the task is the task's outcome and does not run it twice", async () => {
    const locks = fakeLockManager();
    let runs = 0;
    const lock = createWebRefreshLock({ locks });
    await expect(
      lock.run("l", async () => {
        runs += 1;
        throw new Error("renew failed");
      }),
    ).rejects.toThrow("renew failed");
    expect(runs).toBe(1);
  });

  test("when the lock cannot be obtained the task still runs, once", async () => {
    let runs = 0;
    const lock = createWebRefreshLock({
      locks: { request: () => Promise.reject(new Error("SecurityError")) },
    });
    await expect(lock.run("l", async () => (runs += 1))).resolves.toBe(1);
  });
});

describe("lock fallback when Web Locks is absent", () => {
  test("null forces the fallback and the task runs unlocked", async () => {
    const lock = createWebRefreshLock({ locks: null });
    await expect(lock.run("l", async () => "ok")).resolves.toBe("ok");
  });

  test("without an option the lock reads navigator.locks and falls back when it is missing", async () => {
    const original = Object.getOwnPropertyDescriptor(
      globalThis.navigator,
      "locks",
    );
    Object.defineProperty(globalThis.navigator, "locks", {
      value: undefined,
      configurable: true,
    });
    try {
      await expect(
        createWebRefreshLock().run("l", async () => 7),
      ).resolves.toBe(7);
    } finally {
      if (original)
        Object.defineProperty(globalThis.navigator, "locks", original);
      else Reflect.deleteProperty(globalThis.navigator, "locks");
    }
  });

  test("without an option the lock uses navigator.locks when present", async () => {
    const locks = fakeLockManager();
    Object.defineProperty(globalThis.navigator, "locks", {
      value: locks,
      configurable: true,
    });
    try {
      await createWebRefreshLock().run("pantryloop", async () => 1);
      expect(locks.requested).toEqual(["pantryloop"]);
    } finally {
      Reflect.deleteProperty(globalThis.navigator, "locks");
    }
  });

  test("property: the fallback and NO_REFRESH_LOCK return the task result unchanged", async () => {
    await fc.assert(
      fc.asyncProperty(fc.anything(), fc.string(), async (value, name) => {
        const fallback = await createWebRefreshLock({ locks: null }).run(
          name,
          async () => value,
        );
        const none = await NO_REFRESH_LOCK.run(name, async () => value);
        return Object.is(fallback, value) && Object.is(none, value);
      }),
      { numRuns: 100 },
    );
  });
});
