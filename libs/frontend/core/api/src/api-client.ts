/**
 * API_Client (Requirement 18). The only place in the frontend that talks to the Gateway.
 *
 * Shape: `request()` prepares the request (pure, see request-builder.ts), runs it through an
 * ordered interceptor pipeline, and ends in a transport backed by Angular `HttpClient` with the
 * fetch backend. Behaviour is added by `API_INTERCEPTORS` entries (timeouts, cancellation and
 * de-duplication 19.6, refresh replay 19.13, retry 19.14), registered in order by
 * `request-control.ts`. Nothing in this file implements those.
 *
 * Failures reject with an `ApiError` (never a thrown `Error`), so callers narrow with `isApiError`.
 */
import {
  HttpClient,
  provideHttpClient,
  withFetch,
  type HttpErrorResponse,
  type HttpHeaders,
} from "@angular/common/http";
import {
  InjectionToken,
  inject,
  makeEnvironmentProviders,
  type EnvironmentProviders,
} from "@angular/core";
import type { ApiError } from "@pantryloop/frontend/shared/models";
import { generateCorrelationId } from "@pantryloop/frontend/shared/utilities";
import { firstValueFrom, fromEvent, takeUntil } from "rxjs";
import { cancelledError } from "./abort-signals.ts";
import { provideRequestControl } from "./request-control.ts";
import {
  normalizeHttpError,
  normalizeNonEnvelopeFailure,
} from "./error-normalizer.ts";
import {
  API_ACCESS_TOKEN_SOURCE,
  API_CLIENT_PLATFORM,
  API_REQUEST_CONTEXT,
  API_RUNTIME_CONFIG,
  type AccessTokenSource,
  type ApiRequestContext,
  type ApiRuntimeSettings,
  type ClientPlatform,
} from "./request-context.ts";
import {
  buildRequest,
  type ApiRequestSpec,
  type PreparedRequest,
} from "./request-builder.ts";
import { markDisclosure } from "./disclosure-response.ts";
import {
  applyIdempotency,
  type ApiCallSpec,
  type IdempotencyArg,
} from "./idempotency.ts";

export interface ApiResponse<T = unknown> {
  readonly status: number;
  /** Parsed JSON body, or `null` when the response has none. Not validated: callers validate. */
  readonly body: T;
  /** Response headers with lower-case names. */
  readonly headers: Readonly<Record<string, string>>;
  /** The response `x-correlation-id`, when the Gateway sent a valid one. */
  readonly correlationId?: string;
}

/** What a transport returns for a 2xx response. Failures reject with an `ApiError`. */
export type ApiHttpResponse = ApiResponse;

export type ApiHandler = (request: PreparedRequest) => Promise<ApiHttpResponse>;
export type ApiInterceptor = (
  request: PreparedRequest,
  next: ApiHandler,
) => Promise<ApiHttpResponse>;
export type ApiTransport = ApiHandler;

/** Multi-provided. Earlier entries wrap later ones; the transport is innermost. */
export const API_INTERCEPTORS = new InjectionToken<readonly ApiInterceptor[]>(
  "API_INTERCEPTORS",
);

export interface ApiClientDeps {
  readonly runtime: ApiRuntimeSettings;
  readonly context: ApiRequestContext;
  readonly tokens: AccessTokenSource;
  readonly platform: ClientPlatform;
  readonly transport: ApiTransport;
  readonly interceptors?: readonly ApiInterceptor[];
  /** Replaceable in tests. Defaults to `generateCorrelationId`. */
  readonly newCorrelationId?: () => string;
}

const CORRELATION_HEADER = "x-correlation-id";
const CORRELATION_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;

const headersToRecord = (headers: HttpHeaders): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const name of headers.keys()) {
    const value = headers.get(name);
    if (value !== null) out[name.toLowerCase()] = value;
  }
  return out;
};

const validCorrelationId = (value: string | undefined): string | undefined =>
  value !== undefined && CORRELATION_ID_PATTERN.test(value) ? value : undefined;

/** A function, so control-flow narrowing does not assume the signal stays un-aborted. */
const isAborted = (signal: AbortSignal | undefined): boolean =>
  signal?.aborted === true;

/** Transport on Angular `HttpClient` (fetch backend). Maps every failure to an `ApiError`. */
export const createHttpClientTransport = (http: HttpClient): ApiTransport => {
  return async (request) => {
    const signal = request.signal;
    if (signal?.aborted === true) throw cancelledError(request.correlationId);
    try {
      const source = http.request<unknown>(request.method, request.url, {
        ...(request.body === undefined ? {} : { body: request.body }),
        headers: { ...request.headers },
        observe: "response",
        responseType: "json",
        credentials: request.credentials,
        ...(request.cache === undefined ? {} : { cache: request.cache }),
      });
      // Unsubscribing aborts the underlying fetch (Requirement 20.2).
      const response = await firstValueFrom(
        signal === undefined
          ? source
          : source.pipe(takeUntil(fromEvent(signal, "abort"))),
      );
      const headers = headersToRecord(response.headers);
      const correlationId = validCorrelationId(headers[CORRELATION_HEADER]);
      return {
        status: response.status,
        body: response.body,
        headers,
        ...(correlationId === undefined ? {} : { correlationId }),
      };
    } catch (caught) {
      if (isAborted(signal)) throw cancelledError(request.correlationId);
      throw toApiError(caught, request.correlationId);
    }
  };
};

const toApiError = (
  caught: unknown,
  requestCorrelationId: string,
): ApiError => {
  const failure = caught as Partial<HttpErrorResponse> | null;
  const headers = failure?.headers;
  const status = typeof failure?.status === "number" ? failure.status : 0;
  if (
    headers === undefined ||
    headers === null ||
    typeof headers.get !== "function" ||
    status === 0
  ) {
    // No response arrived. The request ID is the only ID available for support lookups.
    return normalizeNonEnvelopeFailure({
      kind: "network",
      correlationIdHeader: requestCorrelationId,
    });
  }
  if (status >= 200 && status < 300) {
    // A 2xx whose body could not be parsed breaks the contract.
    return normalizeNonEnvelopeFailure({
      kind: "contract",
      status,
      correlationIdHeader: headers.get(CORRELATION_HEADER),
    });
  }
  return normalizeHttpError({
    status,
    body: failure?.error,
    correlationIdHeader: headers.get(CORRELATION_HEADER),
    retryAfterHeader: headers.get("retry-after"),
  });
};

export class ApiClient {
  private readonly pipeline: ApiHandler;
  private readonly newCorrelationId: () => string;

  constructor(private readonly deps: ApiClientDeps) {
    this.newCorrelationId = deps.newCorrelationId ?? generateCorrelationId;
    const interceptors = deps.interceptors ?? [];
    this.pipeline = interceptors.reduceRight<ApiHandler>(
      (next, interceptor) => (request) => interceptor(request, next),
      deps.transport,
    );
  }

  /** Resolves with the 2xx response. Rejects with an `ApiError`. Nothing is sent when preparation fails. */
  async request<T = unknown>(spec: ApiCallSpec): Promise<ApiResponse<T>> {
    const prepared = await this.prepare(applyIdempotency(spec));
    const response = await this.pipeline(prepared);
    return markDisclosure(response) as ApiResponse<T>;
  }

  get<T = unknown>(
    path: string,
    options: Omit<ApiRequestSpec, "method" | "path" | "body"> = {},
  ): Promise<ApiResponse<T>> {
    return this.request<T>({ ...options, method: "GET", path });
  }

  /** Mutating calls require the idempotency argument: a `Submission`, or `idempotencyExempt(reason)`. */
  post<T = unknown>(
    path: string,
    body: unknown,
    idempotency: IdempotencyArg,
    options: Omit<ApiRequestSpec, "method" | "path" | "body"> = {},
  ): Promise<ApiResponse<T>> {
    return this.request<T>({
      ...options,
      method: "POST",
      path,
      body,
      idempotency,
    });
  }

  put<T = unknown>(
    path: string,
    body: unknown,
    idempotency: IdempotencyArg,
    options: Omit<ApiRequestSpec, "method" | "path" | "body"> = {},
  ): Promise<ApiResponse<T>> {
    return this.request<T>({
      ...options,
      method: "PUT",
      path,
      body,
      idempotency,
    });
  }

  patch<T = unknown>(
    path: string,
    body: unknown,
    idempotency: IdempotencyArg,
    options: Omit<ApiRequestSpec, "method" | "path" | "body"> = {},
  ): Promise<ApiResponse<T>> {
    return this.request<T>({
      ...options,
      method: "PATCH",
      path,
      body,
      idempotency,
    });
  }

  delete<T = unknown>(
    path: string,
    idempotency: IdempotencyArg,
    options: Omit<ApiRequestSpec, "method" | "path" | "body"> = {},
  ): Promise<ApiResponse<T>> {
    return this.request<T>({ ...options, method: "DELETE", path, idempotency });
  }

  private async prepare(spec: ApiRequestSpec): Promise<PreparedRequest> {
    const { runtime, context, tokens, platform } = this.deps;
    const correlationId = this.newCorrelationId();
    let accessToken: string | null = null;
    // Session and refresh never carry a token, so the source is not consulted for them.
    if (spec.path !== "/auth/session" && spec.path !== "/auth/refresh") {
      try {
        accessToken = (await tokens.getAccessToken()) ?? null;
      } catch {
        accessToken = null;
      }
    }
    let activeOrganizationId: string | null;
    let locale: string;
    try {
      activeOrganizationId = context.getActiveOrganizationId() ?? null;
      locale = context.getLocale();
    } catch {
      throw normalizeNonEnvelopeFailure({
        kind: "contract",
        correlationIdHeader: correlationId,
      });
    }
    const built = buildRequest({
      spec,
      apiBaseUrl: runtime.apiBaseUrl,
      platform,
      accessToken,
      activeOrganizationId,
      locale,
      correlationId,
    });
    if (!built.ok) throw built.error;
    return built.request;
  }
}

export const API_CLIENT = new InjectionToken<ApiClient>("API_CLIENT", {
  providedIn: "root",
  factory: () =>
    new ApiClient({
      runtime: inject(API_RUNTIME_CONFIG),
      context: inject(API_REQUEST_CONTEXT),
      tokens: inject(API_ACCESS_TOKEN_SOURCE),
      platform: inject(API_CLIENT_PLATFORM),
      transport: createHttpClientTransport(inject(HttpClient)),
      interceptors: inject(API_INTERCEPTORS, { optional: true }) ?? [],
    }),
});

/**
 * Registers `HttpClient` on the fetch backend and the interceptor pipeline in its fixed order
 * (dedupe, refresh replay, retry, concurrency, timeout; see `request-control.ts`). The app still
 * provides `API_RUNTIME_CONFIG`, `API_ACCESS_TOKEN_SOURCE`, `API_REQUEST_CONTEXT`,
 * `API_CLIENT_PLATFORM`, and `API_TOKEN_REFRESHER` (optional; without it `TOKEN_EXPIRED` is surfaced).
 */
export const provideApiClient = (): EnvironmentProviders =>
  makeEnvironmentProviders([
    provideHttpClient(withFetch()),
    provideRequestControl(),
  ]);
