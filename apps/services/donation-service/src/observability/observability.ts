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

/**
 * Domain metrics of the Donation Service. Labels are bounded enumerations (operation, outcome, event type).
 * No label carries an organization, user, donation, image or reservation identifier (NFR-004).
 */
export interface DonationMetrics {
  /** Labels: operation, outcome. */
  readonly operations: Counter;
  /** Labels: operation. */
  readonly operationDuration: Histogram;
  /** Labels: operation, outcome. Supabase Storage calls (FS-020). */
  readonly storageOperations: Counter;
  /** Labels: outcome. Organization Service internal calls (FS-021). */
  readonly organizationCalls: Counter;
  /** Labels: outcome. Expiration sweeper runs. */
  readonly expirationSweeps: Counter;
  /** Labels: event_type, outcome. Consumed events. */
  readonly consumedEvents: Counter;
  /** Labels: outcome. Outbox publish attempts (FS-026). */
  readonly outboxPublishes: Counter;
}

/** Allowed label names per metric. Tests assert this set, so an identifying label cannot be added silently. */
export const DONATION_METRIC_LABELS = {
  donation_operations_total: ["operation", "outcome"],
  donation_operation_duration_seconds: ["operation"],
  donation_storage_operations_total: ["operation", "outcome"],
  donation_organization_calls_total: ["outcome"],
  donation_expiration_sweeps_total: ["outcome"],
  donation_consumed_events_total: ["event_type", "outcome"],
  donation_outbox_publishes_total: ["outcome"],
} as const;

export function createDonationMetrics(
  registry: MetricsRegistry,
): DonationMetrics {
  return {
    operations: registry.counter(
      "donation_operations_total",
      "Donation use case executions by operation and outcome.",
    ),
    operationDuration: registry.histogram(
      "donation_operation_duration_seconds",
      "Donation use case duration in seconds by operation.",
    ),
    storageOperations: registry.counter(
      "donation_storage_operations_total",
      "Supabase Storage calls by operation and outcome.",
    ),
    organizationCalls: registry.counter(
      "donation_organization_calls_total",
      "Organization Service internal calls by outcome.",
    ),
    expirationSweeps: registry.counter(
      "donation_expiration_sweeps_total",
      "Expiration sweeper runs by outcome.",
    ),
    consumedEvents: registry.counter(
      "donation_consumed_events_total",
      "Consumed events by event type and outcome.",
    ),
    outboxPublishes: registry.counter(
      "donation_outbox_publishes_total",
      "Outbox publish attempts by outcome.",
    ),
  };
}

export interface Observability {
  readonly logger: Logger;
  readonly metrics: MetricsRegistry;
  readonly donationMetrics: DonationMetrics;
}

export function createObservability(config: ServiceConfig): Observability {
  const metrics = createMetricsRegistry(config.SERVICE_NAME);
  return {
    logger: createLogger({
      service: config.SERVICE_NAME,
      level: config.LOG_LEVEL,
    }),
    metrics,
    donationMetrics: createDonationMetrics(metrics),
  };
}
