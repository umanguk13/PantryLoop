export interface RetryPolicy {
  /** Maximum number of retries. A retry is allowed only while `attempt < maxAttempts`. */
  readonly maxAttempts: number;
  readonly baseDelayMs: number;
  /** Upper bound of the exponential backoff window. */
  readonly maxDelayMs: number;
  /** Upper bound applied to a server `Retry-After` value. */
  readonly maxRetryAfterMs: number;
}

export type RetryOutcome =
  | { readonly kind: "network-failure" }
  | {
      readonly kind: "status";
      readonly status: number;
      /** `Retry-After` in seconds, when the response carried a valid one. */
      readonly retryAfterSeconds?: number | undefined;
    };

export interface RetryInput {
  readonly method: string;
  readonly outcome: RetryOutcome;
  /** Number of retries already made. The first failure has `attempt` 0. */
  readonly attempt: number;
  readonly policy: RetryPolicy;
  /** Returns a number in [0, 1). Injectable for tests. Defaults to `Math.random`. */
  readonly random?: (() => number) | undefined;
}

export type RetryDecision =
  | { readonly retry: false }
  | { readonly retry: true; readonly delayMs: number };

const RETRYABLE_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD"]);
const RETRYABLE_STATUSES: ReadonlySet<number> = new Set([429, 502, 503, 504]);
const STOP: RetryDecision = { retry: false };
/** Keeps `2 ** attempt` finite for any attempt count. */
const MAX_EXPONENT = 30;

/**
 * Decide whether to retry a failed request. Retries only idempotent reads
 * (GET, HEAD) that failed on the network or with 429, 502, 503 or 504, while
 * `attempt < policy.maxAttempts`. The delay is exponential backoff with full
 * jitter. A `Retry-After` value, capped at `maxRetryAfterMs`, is a lower bound
 * for the delay.
 */
export function decideRetry(input: RetryInput): RetryDecision {
  const { method, outcome, attempt, policy } = input;
  if (!RETRYABLE_METHODS.has(method.toUpperCase())) return STOP;
  if (outcome.kind === "status" && !RETRYABLE_STATUSES.has(outcome.status))
    return STOP;
  if (!Number.isFinite(attempt) || attempt < 0 || attempt >= policy.maxAttempts)
    return STOP;

  const random = input.random ?? Math.random;
  const window = Math.min(
    policy.maxDelayMs,
    policy.baseDelayMs * 2 ** Math.min(Math.floor(attempt), MAX_EXPONENT),
  );
  const r = Math.min(Math.max(random(), 0), 1);
  const jittered = Math.floor(r * window);

  let retryAfterMs = 0;
  if (outcome.kind === "status") {
    const s = outcome.retryAfterSeconds;
    if (s !== undefined && Number.isFinite(s) && s > 0) {
      retryAfterMs = Math.min(s * 1000, policy.maxRetryAfterMs);
    }
  }
  return { retry: true, delayMs: Math.max(jittered, retryAfterMs) };
}
