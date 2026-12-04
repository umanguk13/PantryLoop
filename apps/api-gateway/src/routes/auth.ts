/**
 * `/api/v1/auth` session routes (PL-002 task 9.5; R3, R35, R36, R37, R39, R41, S5).
 *
 * The gateway proxies Supabase Auth. `X-Client-Platform` selects the delivery mode:
 * `web` (default) uses an HttpOnly cookie, `capacitor` and `electron` use the body.
 *
 * R36: a refresh credential appears in a response body only in body mode, and only for a
 * sign-in or when the request presented it in its own body. It is never returned when it
 * arrived by cookie, and the platform header never unlocks it for cookie requests.
 *
 * Every response carries `Cache-Control: no-store`, errors included. Nothing here logs a
 * body, password or token. Mounting, the JSON body parser and the `sensitive` rate-limit
 * class are applied by task 10.1.
 */
import { AppError, forbidden, unauthorized } from "@pantryloop/backend-common";
import { Router } from "express";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import { z } from "zod";
import {
  DEFAULT_COOKIE_SAME_SITE,
  DEFAULT_REFRESH_COOKIE_NAME,
  CLIENT_PLATFORM_HEADER,
  deliveryModeFor,
  readCookie,
  resolveClientPlatform,
  serializeClearCookie,
  serializeRefreshCookie,
} from "../auth/session-cookie.ts";
import type {
  CookieSettings,
  DeliveryMode,
  SameSiteSetting,
} from "../auth/session-cookie.ts";
import type {
  SupabaseAuthClient,
  SupabaseSession,
} from "../auth/supabase-auth-client.ts";
import { parseAllowedOrigins } from "../middleware/cors.ts";

export interface AuthRoutesOptions {
  readonly supabase: SupabaseAuthClient;
  /** CORS_ALLOWED_ORIGINS (raw string or list). Same parser as the CORS middleware. */
  readonly allowedOrigins: string | readonly string[] | undefined;
  /** AUTH_REFRESH_COOKIE_NAME */
  readonly cookieName?: string | undefined;
  /** AUTH_COOKIE_SAME_SITE */
  readonly sameSite?: SameSiteSetting | undefined;
  /** False only in local development. */
  readonly secureCookie: boolean;
}

const signInSchema = z
  .object({
    email: z.string().min(1).max(320),
    password: z.string().min(1).max(1024),
  })
  .strict();
const refreshBodySchema = z
  .object({ refreshToken: z.string().min(1).max(4096) })
  .strict();
const emptyBodySchema = z.object({}).strict();

interface SessionBody {
  accessToken: string;
  tokenType: "Bearer";
  expiresAt: string;
  refreshToken?: string;
}

function bodyOf(req: Request): unknown {
  return req.body ?? {};
}

function bearerOf(req: Request): string | undefined {
  const header = req.header("authorization");
  const match = /^Bearer\s+(\S+)$/i.exec(header ?? "");
  return match?.[1];
}

export function authRoutes(options: AuthRoutesOptions): Router {
  const allowlist = parseAllowedOrigins(options.allowedOrigins);
  const cookie: CookieSettings = {
    name: options.cookieName ?? DEFAULT_REFRESH_COOKIE_NAME,
    sameSite: options.sameSite ?? DEFAULT_COOKIE_SAME_SITE,
    secure: options.secureCookie,
  };

  const modeOf = (req: Request): DeliveryMode =>
    deliveryModeFor(resolveClientPlatform(req.header(CLIENT_PLATFORM_HEADER)));

  /** Exact-match Origin check, run before any call to Supabase (R37). */
  const requireAllowedOrigin = (req: Request): void => {
    const origin = req.header("origin");
    if (origin === undefined || !allowlist.has(origin)) throw forbidden();
  };

  const respondWithSession = (
    res: Response,
    mode: DeliveryMode,
    session: SupabaseSession,
    refreshInBody: boolean,
  ): void => {
    const body: SessionBody = {
      accessToken: session.accessToken,
      tokenType: "Bearer",
      expiresAt: session.expiresAt,
    };
    if (mode === "cookie") {
      res.setHeader(
        "Set-Cookie",
        serializeRefreshCookie(cookie, session.refreshToken),
      );
    } else if (refreshInBody) {
      body.refreshToken = session.refreshToken;
    }
    res.status(200).json(body);
  };

  const wrap =
    (handler: (req: Request, res: Response) => Promise<void>): RequestHandler =>
    (req: Request, res: Response, next: NextFunction): void => {
      handler(req, res).catch(next);
    };

  const router = Router();

  // Set first so that errors from these routes are never cacheable either.
  router.use((_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });

  router.post(
    "/session",
    wrap(async (req, res) => {
      const mode = modeOf(req);
      const { email, password } = signInSchema.parse(bodyOf(req));
      const session = await options.supabase.signIn(email, password);
      respondWithSession(res, mode, session, true);
    }),
  );

  router.post(
    "/refresh",
    wrap(async (req, res) => {
      const mode = modeOf(req);
      let refreshToken: string;
      if (mode === "cookie") {
        requireAllowedOrigin(req);
        emptyBodySchema.parse(bodyOf(req));
        const fromCookie = readCookie(req.header("cookie"), cookie.name);
        if (fromCookie === undefined) throw unauthorized();
        refreshToken = fromCookie;
      } else {
        refreshToken = refreshBodySchema.parse(bodyOf(req)).refreshToken;
      }
      const session = await options.supabase.refresh(refreshToken);
      // Body mode only reaches here with a credential presented in its own body.
      respondWithSession(res, mode, session, mode === "body");
    }),
  );

  router.post(
    "/logout",
    wrap(async (req, res) => {
      const mode = modeOf(req);
      if (mode === "cookie") requireAllowedOrigin(req);
      emptyBodySchema.parse(bodyOf(req));
      if (mode === "cookie") {
        res.setHeader("Set-Cookie", serializeClearCookie(cookie));
      }
      const accessToken = bearerOf(req);
      if (accessToken !== undefined) {
        try {
          await options.supabase.signOut(accessToken);
        } catch (error) {
          // An already-invalid token means the session is effectively gone.
          const alreadyInvalid =
            error instanceof AppError && error.code === "UNAUTHENTICATED";
          if (!alreadyInvalid) throw error;
        }
      }
      res.status(204).end();
    }),
  );

  return router;
}
