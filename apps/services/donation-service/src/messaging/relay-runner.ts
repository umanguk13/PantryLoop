import type { Logger, OutboxRelay } from "@pantryloop/backend-common";

export interface RelayRunnerOptions {
  readonly relay: Pick<OutboxRelay, "relayOnce">;
  readonly logger: Logger;
  /** Wait between polls when the last poll published nothing or failed. */
  readonly pollIntervalMs?: number;
}

const DEFAULT_POLL_INTERVAL_MS = 1000;

/**
 * Polls the PL-000 `OutboxRelay` until stopped. A poll that published a full batch is followed at once, an
 * empty or failed poll waits `pollIntervalMs`. Errors are logged by name only and never stop the loop.
 * `stop()` resolves after the poll in progress has ended.
 */
export class RelayRunner {
  private readonly options: RelayRunnerOptions;
  private running: Promise<void> | undefined;
  private stopRequested = false;
  private wake: (() => void) | undefined;

  constructor(options: RelayRunnerOptions) {
    this.options = options;
  }

  start(): void {
    if (this.running !== undefined) return;
    this.stopRequested = false;
    this.running = this.loop();
  }

  async stop(): Promise<void> {
    this.stopRequested = true;
    this.wake?.();
    await this.running;
    this.running = undefined;
  }

  private async loop(): Promise<void> {
    const interval = this.options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    while (!this.stopRequested) {
      let idle = true;
      try {
        const result = await this.options.relay.relayOnce();
        idle = result.failed || result.published === 0;
        if (result.failed) {
          this.options.logger.warn("outbox relay publish failed", {});
        }
      } catch (error) {
        this.options.logger.warn("outbox relay poll failed", {
          error: error instanceof Error ? error.name : "unknown",
        });
      }
      if (idle && !this.stopRequested) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, interval);
          this.wake = () => {
            clearTimeout(timer);
            resolve();
          };
        });
        this.wake = undefined;
      }
    }
  }
}
