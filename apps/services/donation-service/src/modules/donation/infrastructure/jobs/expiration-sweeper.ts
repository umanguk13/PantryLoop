import type { ExpirationSweepResult } from "../../application/run-expiration-sweep.ts";

/**
 * In-process scheduler for the expiration sweep (FR-068, FR-070). Runs one sweep, waits the configured
 * interval after it finishes, then runs again, so sweeps of one process never overlap. `stop()` cancels
 * the timer and resolves after any sweep in progress has ended. Wired into the application in task 16.1.
 */

export interface ExpirationSweeperOptions {
  /** `expirationSweepIntervalSeconds` from the service configuration. Positive number. */
  readonly intervalSeconds: number;
  /**
   * One sweep. Receives `shouldStop`, which turns true after `stop()` so a long sweep can end between donations.
   */
  readonly sweep: (shouldStop: () => boolean) => Promise<ExpirationSweepResult>;
  readonly onResult?: (result: ExpirationSweepResult) => void;
  /** A sweep that throws is reported here and does not stop the schedule. */
  readonly onError?: (error: unknown) => void;
  /** Injected for tests. */
  readonly setTimer?: (callback: () => void, ms: number) => unknown;
  readonly clearTimer?: (handle: unknown) => void;
}

export class ExpirationSweeper {
  private readonly options: ExpirationSweeperOptions;
  private readonly setTimer: (callback: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;
  private timer: unknown = null;
  private running: Promise<void> | null = null;
  private started = false;
  private stopping = false;

  constructor(options: ExpirationSweeperOptions) {
    if (
      !Number.isFinite(options.intervalSeconds) ||
      options.intervalSeconds <= 0
    ) {
      throw new RangeError("intervalSeconds must be a positive number");
    }
    this.options = options;
    this.setTimer =
      options.setTimer ?? ((callback, ms) => setTimeout(callback, ms));
    this.clearTimer =
      options.clearTimer ??
      ((handle) => {
        clearTimeout(handle as NodeJS.Timeout);
      });
  }

  get isRunning(): boolean {
    return this.started && !this.stopping;
  }

  /** Starts the schedule with an immediate first sweep. Calling it again while started does nothing. */
  start(): void {
    if (this.started) return;
    this.started = true;
    this.stopping = false;
    this.schedule(0);
  }

  /** Cancels the next sweep and waits for the one in progress, if any. Safe to call more than once. */
  async stop(): Promise<void> {
    if (!this.started) return;
    this.stopping = true;
    if (this.timer !== null) {
      this.clearTimer(this.timer);
      this.timer = null;
    }
    await this.running;
    this.started = false;
    this.stopping = false;
  }

  /** Runs one sweep now, outside the schedule. Errors go to `onError`. */
  runOnce(): Promise<void> {
    return this.execute();
  }

  private schedule(ms: number): void {
    this.timer = this.setTimer(() => {
      this.timer = null;
      this.running = this.execute().finally(() => {
        this.running = null;
        if (this.started && !this.stopping) {
          this.schedule(this.options.intervalSeconds * 1000);
        }
      });
    }, ms);
    // A pending sweep timer must not keep the process alive on its own.
    (this.timer as { unref?: () => void } | null)?.unref?.();
  }

  private async execute(): Promise<void> {
    try {
      const result = await this.options.sweep(() => this.stopping);
      this.options.onResult?.(result);
    } catch (error) {
      this.options.onError?.(error);
    }
  }
}
