import {
  createLogger,
  createMetricsRegistry,
} from "@pantryloop/backend-common";
import type {
  Counter,
  Histogram,
  Logger,
  MetricsRegistry,
} from "@pantryloop/backend-common";
import type { ServiceConfig } from "../config/config.ts";

/** Single-series gauge. The shared registry has counters and histograms only. */
export class Gauge {
  readonly name: string;
  readonly help: string;
  private value = 0;
  constructor(name: string, help: string) {
    this.name = name;
    this.help = help;
  }
  set(value: number): void {
    this.value = value;
  }
  render(): string[] {
    return [
      `# HELP ${this.name} ${this.help}`,
      `# TYPE ${this.name} gauge`,
      `${this.name} ${this.value}`,
    ];
  }
}

/**
 * Metric names and label sets (design.md, Observability). Labels are bounded
 * enums only: never organization names or ids, user ids, emails or free text.
 */
export const ORGANIZATION_METRIC_LABELS = {
  organization_requests_total: ["route", "status"],
  organization_request_duration_seconds: ["route"],
  organization_status_transitions_total: ["from", "to"],
  organization_invitation_failures_total: [],
  organization_document_rejections_total: ["reason"],
  organization_outbox_unpublished: [],
  organization_denied_total: ["reason"],
  organization_policy_unconfigured_total: ["policy"],
} as const;

export interface OrganizationMetrics {
  readonly requests: Counter;
  readonly requestDuration: Histogram;
  readonly statusTransitions: Counter;
  readonly invitationFailures: Counter;
  readonly documentRejections: Counter;
  readonly outboxUnpublished: Gauge;
  readonly denied: Counter;
  readonly policyUnconfigured: Counter;
}

export function registerOrganizationMetrics(registry: MetricsRegistry): {
  readonly metrics: OrganizationMetrics;
  readonly registry: MetricsRegistry;
} {
  const outboxUnpublished = new Gauge(
    "organization_outbox_unpublished",
    "Outbox events not yet published.",
  );
  const metrics: OrganizationMetrics = {
    requests: registry.counter(
      "organization_requests_total",
      "Organization service requests by route pattern and status.",
    ),
    requestDuration: registry.histogram(
      "organization_request_duration_seconds",
      "Organization service request duration in seconds by route pattern.",
    ),
    statusTransitions: registry.counter(
      "organization_status_transitions_total",
      "Organization verification status transitions.",
    ),
    invitationFailures: registry.counter(
      "organization_invitation_failures_total",
      "Failed invitation attempts.",
    ),
    documentRejections: registry.counter(
      "organization_document_rejections_total",
      "Rejected verification document uploads by reason code.",
    ),
    outboxUnpublished,
    denied: registry.counter(
      "organization_denied_total",
      "Tenant and role denials by reason code.",
    ),
    policyUnconfigured: registry.counter(
      "organization_policy_unconfigured_total",
      "Policy settings used while unconfigured.",
    ),
  };
  const baseRender = registry.render.bind(registry);
  const extended: MetricsRegistry = {
    httpRequests: registry.httpRequests,
    httpDuration: registry.httpDuration,
    counter: (name, help) => registry.counter(name, help),
    histogram: (name, help, buckets) => registry.histogram(name, help, buckets),
    render: () => `${baseRender()}${outboxUnpublished.render().join("\n")}\n`,
  };
  return { metrics, registry: extended };
}

export interface Observability {
  readonly logger: Logger;
  readonly metrics: MetricsRegistry;
  readonly organization: OrganizationMetrics;
}

export function createObservability(config: ServiceConfig): Observability {
  const registered = registerOrganizationMetrics(
    createMetricsRegistry(config.SERVICE_NAME),
  );
  return {
    logger: createLogger({
      service: config.SERVICE_NAME,
      level: config.LOG_LEVEL,
    }),
    metrics: registered.registry,
    organization: registered.metrics,
  };
}
