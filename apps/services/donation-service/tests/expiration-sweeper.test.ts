// PL-004 task 9.2: scheduling behavior of the in-process expiration sweeper (no database).
// Validates: FR-068, AC-018.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { ExpirationSweeper } from "../src/modules/donation/infrastructure/jobs/expiration-sweeper.ts";

const empty = { expiredIds: [], failedIds: [] } as const;
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

describe("ExpirationSweeper", () => {
  test("runs at the configured interval and stops cleanly", async () => {
    const delays: number[] = [];
    let sweeps = 0;
    const sweeper = new ExpirationSweeper({
      intervalSeconds: 7,
      sweep: () => {
        sweeps += 1;
        return Promise.resolve(empty);
      },
      setTimer: (callback, ms) => {
        delays.push(ms);
        queueMicrotask(() => {
          if (delays.length < 3) callback();
        });
        return {};
      },
      clearTimer: () => undefined,
    });
    sweeper.start();
    await tick();
    await tick();
    assert.deepEqual(delays.slice(0, 3), [0, 7000, 7000]);
    assert.equal(sweeps, 2, "two timers fired, the third stays pending");
    await sweeper.stop();
    assert.equal(sweeper.isRunning, false);
  });

  test("stop waits for a sweep in progress, signals it to end and schedules nothing more", async () => {
    let release: () => void = () => undefined;
    let sawStop = false;
    let timers = 0;
    let fire: () => void = () => undefined;
    const sweeper = new ExpirationSweeper({
      intervalSeconds: 1,
      sweep: async (shouldStop) => {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        sawStop = shouldStop();
        return empty;
      },
      setTimer: (callback) => {
        timers += 1;
        fire = callback;
        return {};
      },
      clearTimer: () => undefined,
    });
    sweeper.start();
    fire();
    let stopped = false;
    const stopping = sweeper.stop().then(() => {
      stopped = true;
    });
    await tick();
    assert.equal(stopped, false, "stop waits for the running sweep");
    release();
    await stopping;
    assert.equal(sawStop, true);
    assert.equal(timers, 1, "no timer after stop");
  });

  test("a failing sweep is reported and the schedule continues", async () => {
    const errors: unknown[] = [];
    let calls = 0;
    const fires: (() => void)[] = [];
    const sweeper = new ExpirationSweeper({
      intervalSeconds: 1,
      sweep: () => {
        calls += 1;
        return calls === 1
          ? Promise.reject(new Error("db down"))
          : Promise.resolve(empty);
      },
      onError: (error) => errors.push(error),
      setTimer: (callback) => {
        fires.push(callback);
        return {};
      },
      clearTimer: () => undefined,
    });
    sweeper.start();
    fires[0]?.();
    await tick();
    assert.equal(errors.length, 1);
    assert.equal(fires.length, 2, "next sweep scheduled after a failure");
    await sweeper.stop();
  });

  test("rejects a non-positive interval and ignores a second start", () => {
    assert.throws(
      () =>
        new ExpirationSweeper({
          intervalSeconds: 0,
          sweep: () => Promise.resolve(empty),
        }),
      RangeError,
    );
    let timers = 0;
    const sweeper = new ExpirationSweeper({
      intervalSeconds: 1,
      sweep: () => Promise.resolve(empty),
      setTimer: () => {
        timers += 1;
        return {};
      },
      clearTimer: () => undefined,
    });
    sweeper.start();
    sweeper.start();
    assert.equal(timers, 1);
  });
});
