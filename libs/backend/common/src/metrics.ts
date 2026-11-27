import { Router } from "express";
import type { NextFunction, Request, Response } from "express";

const DEFAULT_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5];

type Labels = Readonly<Record<string, string>>;

const escapeLabel = (value: string): string =>
  value.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/"/g, '\\"');

function formatLabels(labels: Labels, extra?: Labels): string {
  const entries = Object.entries({ ...labels, ...extra });
  if (entries.length === 0) return "";
  return `{${entries.map(([k, v]) => `${k}="${escapeLabel(v)}"`).join(",")}}`;
}

const keyOf = (labels: Labels): string =>
  JSON.stringify(Object.entries(labels).sort(([a], [b]) => a.localeCompare(b)));

export class Counter {
  private readonly values = new Map<
    string,
    { labels: Labels; value: number }
  >();
  readonly name: string;
  readonly help: string;
  constructor(name: string, help: string) {
    this.name = name;
    this.help = help;
  }

  inc(labels: Labels = {}, amount = 1): void {
    const key = keyOf(labels);
    const current = this.values.get(key);
    if (current) current.value += amount;
    else this.values.set(key, { labels, value: amount });
  }

  render(): string[] {
    const lines = [
      `# HELP ${this.name} ${this.help}`,
      `# TYPE ${this.name} counter`,
    ];
    for (const { labels, value } of this.values.values()) {
      lines.push(`${this.name}${formatLabels(labels)} ${value}`);
    }
    return lines;
  }
}

export class Histogram {
  private readonly series = new Map<
    string,
    { labels: Labels; counts: number[]; sum: number; count: number }
  >();
  readonly name: string;
  readonly help: string;
  readonly buckets: readonly number[];
  constructor(
    name: string,
    help: string,
    buckets: readonly number[] = DEFAULT_BUCKETS,
  ) {
    this.name = name;
    this.help = help;
    this.buckets = buckets;
  }

  observe(value: number, labels: Labels = {}): void {
    const key = keyOf(labels);
    let series = this.series.get(key);
    if (!series) {
      series = {
        labels,
        counts: this.buckets.map(() => 0),
        sum: 0,
        count: 0,
      };
      this.series.set(key, series);
    }
    this.buckets.forEach((bound, index) => {
      if (value <= bound)
        series.counts[index] = (series.counts[index] ?? 0) + 1;
    });
    series.sum += value;
    series.count += 1;
  }

  render(): string[] {
    const lines = [
      `# HELP ${this.name} ${this.help}`,
      `# TYPE ${this.name} histogram`,
    ];
    for (const { labels, counts, sum, count } of this.series.values()) {
      this.buckets.forEach((bound, index) => {
        lines.push(
          `${this.name}_bucket${formatLabels(labels, { le: String(bound) })} ${counts[index] ?? 0}`,
        );
      });
      lines.push(
        `${this.name}_bucket${formatLabels(labels, { le: "+Inf" })} ${count}`,
      );
      lines.push(`${this.name}_sum${formatLabels(labels)} ${sum}`);
      lines.push(`${this.name}_count${formatLabels(labels)} ${count}`);
    }
    return lines;
  }
}

export interface MetricsRegistry {
  readonly httpRequests: Counter;
  readonly httpDuration: Histogram;
  counter(name: string, help: string): Counter;
  histogram(name: string, help: string, buckets?: readonly number[]): Histogram;
  render(): string;
}

export function createMetricsRegistry(serviceName: string): MetricsRegistry {
  const metrics: (Counter | Histogram)[] = [];
  const add = <T extends Counter | Histogram>(metric: T): T => {
    metrics.push(metric);
    return metric;
  };
  const httpRequests = add(
    new Counter("http_requests_total", "Total HTTP requests."),
  );
  const httpDuration = add(
    new Histogram(
      "http_request_duration_seconds",
      "HTTP request duration in seconds.",
    ),
  );
  return {
    httpRequests,
    httpDuration,
    counter: (name, help) => add(new Counter(name, help)),
    histogram: (name, help, buckets) => add(new Histogram(name, help, buckets)),
    render: () =>
      [
        "# HELP service_info Static service information.",
        "# TYPE service_info gauge",
        `service_info${formatLabels({ service: serviceName })} 1`,
        ...metrics.flatMap((m) => m.render()),
        "",
      ].join("\n"),
  };
}

/**
 * Records request count and duration. The route label is the matched route
 * pattern, never the raw URL, to keep cardinality bounded and ids out of metrics.
 */
export function metricsMiddleware(registry: MetricsRegistry) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const start = process.hrtime.bigint();
    res.on("finish", () => {
      const seconds = Number(process.hrtime.bigint() - start) / 1e9;
      const routePath: unknown = (req.route as { path?: unknown } | undefined)
        ?.path;
      const route =
        typeof routePath === "string"
          ? `${req.baseUrl}${routePath}`
          : "unmatched";
      const labels = {
        method: req.method,
        route,
        status: String(res.statusCode),
      };
      registry.httpRequests.inc(labels);
      registry.httpDuration.observe(seconds, labels);
    });
    next();
  };
}

/** GET /metrics in Prometheus text format. Returns 404 when disabled. */
export function createMetricsRouter(
  registry: MetricsRegistry,
  options: { readonly enabled?: boolean } = {},
): Router {
  const router = Router();
  router.get("/metrics", (_req, res) => {
    if (options.enabled === false) {
      res.status(404).end();
      return;
    }
    res
      .status(200)
      .type("text/plain; version=0.0.4; charset=utf-8")
      .setHeader("Cache-Control", "no-store")
      .send(registry.render());
  });
  return router;
}
