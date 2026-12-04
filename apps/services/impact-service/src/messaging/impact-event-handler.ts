// Impact event handler for the single `impact.events` queue (tasks 5.3-5.9 hosting).
// Bounded in-process retry with exponential backoff; a NonRetryableEventError
// (schema-invalid payload) is rethrown at once so the message dead-letters without
// delay (EVT-005, FS-012, FS-013). A rethrown error rejects the delivery without
// requeue and the queue's dead-letter exchange routes it to `impact.events.dlq`.
import type { Logger } from "@pantryloop/backend-common";
import type { EventEnvelope } from "@pantryloop/contracts";
import {
  consumeImpactEvent,
  NonRetryableEventError,
} from "../modules/impact/application/consumers/consume-impact-event.ts";
import type { ConsumeDeps } from "../modules/impact/application/consumers/consume-impact-event.ts";

export interface ConsumerRetryPolicy {
  /** Total handler calls, including the first. At least 1. */
  readonly maxAttempts: number;
  /** Delay before call n+1 is `baseDelayMs * 2^(n-1)`. */
  readonly baseDelayMs: number;
}

/** Technical defaults matching the PL-000 consumer mechanism; not product values. */
export const DEFAULT_CONSUMER_RETRY_POLICY: ConsumerRetryPolicy = {
  maxAttempts: 3,
  baseDelayMs: 200,
};

export interface ImpactEventHandlerDeps extends ConsumeDeps {
  readonly logger: Logger;
  readonly retry?: ConsumerRetryPolicy;
  /** Injected for tests. */
  readonly sleep?: (ms: number) => Promise<void>;
}

export interface EventHandlerContext {
  readonly correlationId: string;
}

export type EventHandler = (
  event: EventEnvelope,
  ctx: EventHandlerContext,
) => Promise<void>;

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

export function createImpactEventHandler(
  deps: ImpactEventHandlerDeps,
): EventHandler {
  const policy = deps.retry ?? DEFAULT_CONSUMER_RETRY_POLICY;
  const sleep = deps.sleep ?? defaultSleep;
  return async (event, ctx) => {
    for (let attempt = 1; ; attempt += 1) {
      try {
        const outcome = await consumeImpactEvent(
          deps,
          event,
          ctx.correlationId,
        );
        deps.logger.info("impact event consumed", {
          eventId: event.eventId,
          eventType: event.eventType,
          correlationId: ctx.correlationId,
          outcome,
        });
        return;
      } catch (error) {
        const errorName = error instanceof Error ? error.name : "unknown";
        if (error instanceof NonRetryableEventError) {
          deps.logger.warn("impact event schema-invalid, dead-lettering", {
            eventId: event.eventId,
            eventType: event.eventType,
            correlationId: ctx.correlationId,
          });
          throw error;
        }
        if (attempt >= policy.maxAttempts) {
          deps.logger.warn("impact event retries exhausted", {
            eventId: event.eventId,
            eventType: event.eventType,
            attempt,
            error: errorName,
          });
          throw error;
        }
        deps.logger.warn("impact event failed, retrying", {
          eventId: event.eventId,
          attempt,
          error: errorName,
        });
        await sleep(policy.baseDelayMs * 2 ** (attempt - 1));
      }
    }
  };
}
