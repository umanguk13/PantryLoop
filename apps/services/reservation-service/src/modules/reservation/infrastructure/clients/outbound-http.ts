import {
  AppError,
  notFound,
  type ServiceIdentitySigner,
} from "@pantryloop/backend-common";
import type { ZodType } from "zod";

/** Caller name carried in every outbound Service_Token (SEC-006). */
export const RESERVATION_SERVICE_CALLER = "reservation-service";

/** Engineering defaults. Reserve-time calls are on the hot path, so they stay short (design.md, Trade-offs). */
export const DEFAULT_OUTBOUND_TIMEOUT_MS = 3000;
export const DEFAULT_OUTBOUND_TOKEN_TTL_SECONDS = 60;

export type DependencyName = "donation" | "organization" | "matching";

/** Per-call context. The correlation ID is forwarded as `x-correlation-id`. */
export interface OutboundCallContext {
  readonly correlationId?: string;
}

/**
 * FS-014. A dependency is unavailable, so the reserve request fails closed. Same code, status and message as
 * `upstreamUnavailable()`, plus `details.dependency` (a fixed name, never a URL or an upstream body).
 */
export const dependencyUnavailable = (dependency: DependencyName): AppError =>
  new AppError(
    503,
    "UPSTREAM_UNAVAILABLE",
    "A required dependency is temporarily unavailable.",
    { dependency },
  );

export interface ServiceTokenProviderOptions {
  /** Signs with this service's own private key (libs/backend/common). */
  readonly signer: Pick<ServiceIdentitySigner, "sign">;
  /** Audience claim of the receiving service, from configuration. */
  readonly audience: string;
  readonly scopes: readonly string[];
  readonly ttlSeconds?: number;
}

/** Mints a fresh short-lived Service_Token per call. Nothing is cached, so a token never outlives its TTL. */
export function createServiceTokenProvider(
  options: ServiceTokenProviderOptions,
): () => Promise<string> {
  return () =>
    options.signer.sign(
      {
        caller: RESERVATION_SERVICE_CALLER,
        audience: options.audience,
        scopes: options.scopes,
      },
      options.ttlSeconds ?? DEFAULT_OUTBOUND_TOKEN_TTL_SECONDS,
    );
}

export interface CallJsonOptions<T> {
  readonly dependency: DependencyName;
  readonly baseUrl: string;
  readonly path: string;
  readonly method: "GET" | "POST";
  readonly body?: unknown;
  readonly getToken: () => Promise<string>;
  readonly schema: ZodType<T>;
  readonly timeoutMs: number;
  readonly fetchImpl: typeof fetch;
  readonly context?: OutboundCallContext | undefined;
}

/**
 * One authenticated JSON call. A 404 becomes NOT_FOUND (the subject does not exist). Every other failure
 * (token error, network, timeout, non-2xx, malformed body) becomes UPSTREAM_UNAVAILABLE with
 * `details.dependency`. The cause and the upstream body are dropped on purpose: they could carry URLs, ids
 * or private data (PRV-001).
 */
export async function callJson<T>(options: CallJsonOptions<T>): Promise<T> {
  const url = `${options.baseUrl.replace(/\/+$/, "")}${options.path}`;
  let response: Response;
  try {
    const token = await options.getToken();
    const headers: Record<string, string> = {
      authorization: `Bearer ${token}`,
      accept: "application/json",
    };
    if (options.body !== undefined)
      headers["content-type"] = "application/json";
    const correlationId = options.context?.correlationId;
    if (correlationId) headers["x-correlation-id"] = correlationId;
    response = await options.fetchImpl(url, {
      method: options.method,
      headers,
      ...(options.body !== undefined && { body: JSON.stringify(options.body) }),
      signal: AbortSignal.timeout(options.timeoutMs),
    });
  } catch {
    throw dependencyUnavailable(options.dependency);
  }
  if (response.status === 404) {
    // Release the connection without reading the body.
    await response.body?.cancel().catch(() => undefined);
    throw notFound();
  }
  try {
    if (!response.ok) throw new Error("unexpected upstream status");
    return options.schema.parse(await response.json());
  } catch {
    throw dependencyUnavailable(options.dependency);
  }
}

/** Shared by the Stub clients: a switch that makes every call fail closed. */
export interface StubAvailability {
  setUnavailable(unavailable: boolean): void;
}
