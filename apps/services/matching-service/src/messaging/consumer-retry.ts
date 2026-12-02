import type { Logger } from "@pantryloop/backend-common";
import { NonRetryableEventError } from "../modules/matching/application/consume-event-common.ts";

export {
  EventSchemaInvalidError,
  NonRetryableEventError,
} from "../modules/matching/application/consume-event-common.ts";

/**
 * Bounded retry for event handlers (EVT-005, FS-014), shared by the Organization and Donation consumers.
 *
 * A handler that throws is called again after an exponential backoff, up to `maxAttempts` calls in total.
 * When the last attempt also throws, the error is rethrown. The PL-000 `AmqpConsumer` that hosts the handler
 * runs with a single attempt, so the rethrown error rejects the message without requeue and the queue's
 * dead-letter exchange routes it to `matching.events.dlq`.
 *
 * An error marked `NonRetryableEventError` (schema-invalid payload) is rethrown at once: the message can never
 * become valid, so a retry only delays the dead-lettering (design.md, error handling).
 *
 * Retries run in-process on the unacknowledged delivery, so the broker redelivers it if this process dies
 * mid-retry. Each attempt runs the whole handler, including its database transaction, so a failed attempt
 * leaves no inbox row and no projection change behind.
 */
export interface ConsumerRetryPolicy {
  /** Total handler calls, including the first. At least 1. */
  readonly maxAttempts: number;
  /** Delay before call n+1 is `baseDelayMs * 2^(n-1)`. */
  readonly baseDelayMs: number;
}

/**
 * Technical defaults, taken from the PL-000 consumer mechanism (`AmqpConsumer` in
 * `libs/backend/common/src/messaging-amqp.ts`: `maxAttempts` default 3, `backoffMs` default 200), which the
 * donation-service consumer also runs with. They are not product values. The wiring task may override them.
 */
export const DEFAULT_CONSUMER_RETRY_POLICY: ConsumerRetryPolicy = {
  maxAttempts: 3,
  baseDelayMs: 200,
};

export function assertValidRetryPolicy(policy: ConsumerRetryPolicy): void {
  if (!Number.isInteger(policy.maxAttempts) || policy.maxAttempts < 1) {
    throw new RangeError("maxAttempts must be an integer of 1 or more");
  }
  if (!Number.isFinite(policy.baseDelayMs) || policy.baseDelayMs < 0) {
    throw new RangeError("baseDelayMs must be a number of 0 or more");
  }
}

export interface RetryOptions {
  readonly policy?: ConsumerRetryPolicy;
  readonly logger?: Logger;
  /** Injected for tests. */
  readonly sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Wraps `handler` with the bounded retry above. Logs the error class name only, never a message or payload.
 */
export function withBoundedRetry<A extends unknown[]>(
  handler: (...args: A) => Promise<void>,
  options: RetryOptions = {},
): (...args: A) => Promise<void> {
  const policy = options.policy ?? DEFAULT_CONSUMER_RETRY_POLICY;
  assertValidRetryPolicy(policy);
  const sleep = options.sleep ?? defaultSleep;
  return async (...args: A): Promise<void> => {
    for (let attempt = 1; ; attempt += 1) {
      try {
        await handler(...args);
        return;
      } catch (error) {
        if (error instanceof NonRetryableEventError) throw error;
        const errorName = error instanceof Error ? error.name : "unknown";
        if (attempt >= policy.maxAttempts) {
          options.logger?.warn("event handler retries exhausted", {
            attempt,
            maxAttempts: policy.maxAttempts,
            error: errorName,
          });
          throw error;
        }
        options.logger?.warn("event handler failed, retrying", {
          attempt,
          maxAttempts: policy.maxAttempts,
          error: errorName,
        });
        await sleep(policy.baseDelayMs * 2 ** (attempt - 1));
      }
    }
  };
}
