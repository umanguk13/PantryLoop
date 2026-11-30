import {
  authProviderUnavailable,
  unauthorized,
} from "@pantryloop/backend-common";
import type { Logger } from "@pantryloop/backend-common";
import { z } from "zod";

/**
 * Port to Supabase Auth (GoTrue REST) for the gateway's session endpoints
 * (R39, S1). Only the anon key is ever used. No request or response body is
 * logged.
 */

export interface SupabaseSession {
  readonly accessToken: string;
  /** ISO 8601 UTC. */
  readonly expiresAt: string;
  /** The route layer (task 9.5) decides whether this reaches the client. */
  readonly refreshToken: string;
}

export interface SupabaseAuthClient {
  /** 4xx maps to UNAUTHENTICATED. Network failure, timeout or 5xx maps to AUTH_PROVIDER_UNAVAILABLE. */
  signIn(email: string, password: string): Promise<SupabaseSession>;
  refresh(refreshToken: string): Promise<SupabaseSession>;
  signOut(accessToken: string): Promise<void>;
}

export interface HttpSupabaseAuthClientOptions {
  readonly supabaseUrl: string;
  readonly anonKey: string;
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => Date;
  readonly logger?: Logger;
}

export const DEFAULT_SUPABASE_AUTH_TIMEOUT_MS = 5000;

const tokenResponseSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  expires_in: z.number().positive().optional(),
  expires_at: z.number().positive().optional(),
});

export class HttpSupabaseAuthClient implements SupabaseAuthClient {
  private readonly base: string;
  private readonly anonKey: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => Date;
  private readonly logger: Logger | undefined;

  constructor(options: HttpSupabaseAuthClientOptions) {
    this.base = options.supabaseUrl.replace(/\/+$/, "");
    this.anonKey = options.anonKey;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_SUPABASE_AUTH_TIMEOUT_MS;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? (() => new Date());
    this.logger = options.logger;
  }

  async signIn(email: string, password: string): Promise<SupabaseSession> {
    const res = await this.call("/auth/v1/token?grant_type=password", {
      body: { email, password },
    });
    return this.parseSession(res);
  }

  async refresh(refreshToken: string): Promise<SupabaseSession> {
    const res = await this.call("/auth/v1/token?grant_type=refresh_token", {
      body: { refresh_token: refreshToken },
    });
    return this.parseSession(res);
  }

  async signOut(accessToken: string): Promise<void> {
    await this.call("/auth/v1/logout", { bearer: accessToken });
  }

  private async call(
    path: string,
    init: { body?: Record<string, string>; bearer?: string },
  ): Promise<Response> {
    const headers: Record<string, string> = {
      apikey: this.anonKey,
      "content-type": "application/json",
    };
    if (init.bearer !== undefined) {
      headers["authorization"] = `Bearer ${init.bearer}`;
    }
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.base}${path}`, {
        method: "POST",
        headers,
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
        redirect: "error",
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      // Only the error class is logged. The message may echo the URL or input.
      this.logger?.warn("supabase auth request failed", {
        reason: err instanceof Error ? err.name : "unknown",
      });
      throw authProviderUnavailable();
    }
    if (res.ok) return res;
    // Drain without reading so the connection is released. The body is never logged.
    await res.body?.cancel().catch(() => undefined);
    if (res.status >= 400 && res.status < 500) {
      // 429 from the provider is an availability problem, not bad credentials.
      if (res.status === 429) throw authProviderUnavailable();
      throw unauthorized();
    }
    this.logger?.warn("supabase auth provider error", { status: res.status });
    throw authProviderUnavailable();
  }

  private async parseSession(res: Response): Promise<SupabaseSession> {
    let parsed: z.infer<typeof tokenResponseSchema>;
    try {
      parsed = tokenResponseSchema.parse(await res.json());
    } catch {
      this.logger?.warn("supabase auth returned an unusable response");
      throw authProviderUnavailable();
    }
    const expiresMs =
      parsed.expires_at !== undefined
        ? parsed.expires_at * 1000
        : parsed.expires_in !== undefined
          ? this.now().getTime() + parsed.expires_in * 1000
          : undefined;
    if (expiresMs === undefined) {
      this.logger?.warn("supabase auth returned an unusable response");
      throw authProviderUnavailable();
    }
    return {
      accessToken: parsed.access_token,
      expiresAt: new Date(expiresMs).toISOString(),
      refreshToken: parsed.refresh_token,
    };
  }
}

export interface FakeSupabaseAuthClientOptions {
  /** email -> password */
  readonly users?: Readonly<Record<string, string>>;
  readonly now?: () => Date;
  readonly ttlSeconds?: number;
}

/** Test double. Refresh tokens rotate and are single use, like Supabase. */
export class FakeSupabaseAuthClient implements SupabaseAuthClient {
  readonly signedOut: string[] = [];
  /** Set to make every call fail as the provider being down. */
  unavailable = false;
  private readonly users: Record<string, string>;
  private readonly refreshTokens = new Set<string>();
  private readonly now: () => Date;
  private readonly ttl: number;
  private counter = 0;

  constructor(options: FakeSupabaseAuthClientOptions = {}) {
    this.users = { ...(options.users ?? {}) };
    this.now = options.now ?? (() => new Date());
    this.ttl = options.ttlSeconds ?? 3600;
  }

  signIn(email: string, password: string): Promise<SupabaseSession> {
    if (this.unavailable) return Promise.reject(authProviderUnavailable());
    if (this.users[email] === undefined || this.users[email] !== password) {
      return Promise.reject(unauthorized());
    }
    return Promise.resolve(this.issue());
  }

  refresh(refreshToken: string): Promise<SupabaseSession> {
    if (this.unavailable) return Promise.reject(authProviderUnavailable());
    if (!this.refreshTokens.delete(refreshToken)) {
      return Promise.reject(unauthorized());
    }
    return Promise.resolve(this.issue());
  }

  signOut(accessToken: string): Promise<void> {
    if (this.unavailable) return Promise.reject(authProviderUnavailable());
    this.signedOut.push(accessToken);
    return Promise.resolve();
  }

  private issue(): SupabaseSession {
    this.counter += 1;
    const refreshToken = `fake-refresh-${this.counter}`;
    this.refreshTokens.add(refreshToken);
    return {
      accessToken: `fake-access-${this.counter}`,
      expiresAt: new Date(this.now().getTime() + this.ttl * 1000).toISOString(),
      refreshToken,
    };
  }
}
