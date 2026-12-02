/**
 * Projection staleness indicator (FR-008): the largest observed Refresh_Lag across the projections, for
 * operational visibility. It is read-only data for a scrape. No request path reads it, so it can never
 * authorize or block anything.
 *
 * `MetricsRegistry` from `@pantryloop/backend-common` has counters and histograms only, so the value is
 * rendered as one unlabelled gauge appended to the registry output (see `createObservability`). It has no
 * labels: nothing in it identifies a donation, an organization or a user.
 */
export const PROJECTION_STALENESS_METRIC =
  "matching_projection_refresh_lag_max_seconds";

const HELP =
  "Largest observed projection refresh lag in seconds (source event time to projection write).";

export class ProjectionStalenessGauge {
  private seconds: number | undefined;

  /** Sets the value in milliseconds. A null reading (empty projections) means no lag, so 0. */
  setMilliseconds(milliseconds: number | null): void {
    this.seconds =
      milliseconds === null || !Number.isFinite(milliseconds)
        ? 0
        : Math.max(0, milliseconds) / 1000;
  }

  /** Prometheus text lines. Without a sample only HELP and TYPE are rendered. */
  render(): string[] {
    const lines = [
      `# HELP ${PROJECTION_STALENESS_METRIC} ${HELP}`,
      `# TYPE ${PROJECTION_STALENESS_METRIC} gauge`,
    ];
    if (this.seconds !== undefined) {
      lines.push(`${PROJECTION_STALENESS_METRIC} ${String(this.seconds)}`);
    }
    return lines;
  }
}

export interface StalenessSamplerOptions {
  readonly gauge: ProjectionStalenessGauge;
  /** Reads the largest lag in milliseconds, or null when there is no projection row. */
  readonly read: () => Promise<number | null>;
  readonly intervalMs: number;
  /** Called with a safe error name. A failed sample keeps the previous value and never throws. */
  readonly onError?: (errorName: string) => void;
}

/**
 * Samples the gauge once at start and then every `intervalMs`, in the background. A failing read is
 * reported and skipped. `stop()` ends the timer and waits for a sample in progress.
 */
export class ProjectionStalenessSampler {
  private readonly options: StalenessSamplerOptions;
  private timer: NodeJS.Timeout | undefined;
  private inFlight: Promise<void> | undefined;
  private stopped = true;

  constructor(options: StalenessSamplerOptions) {
    this.options = options;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.schedule(0);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    await this.inFlight;
  }

  /** One sample. Exposed for tests. Never rejects. */
  sampleOnce(): Promise<void> {
    this.inFlight = this.options
      .read()
      .then((value) => {
        this.options.gauge.setMilliseconds(value);
      })
      .catch((error: unknown) => {
        this.options.onError?.(error instanceof Error ? error.name : "unknown");
      });
    return this.inFlight;
  }

  private schedule(delayMs: number): void {
    this.timer = setTimeout(() => {
      void this.sampleOnce().then(() => {
        if (!this.stopped) this.schedule(this.options.intervalMs);
      });
    }, delayMs);
    this.timer.unref();
  }
}
