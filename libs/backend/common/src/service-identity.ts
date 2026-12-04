import type { NextFunction, Request, Response } from "express";
import { AppError, forbidden, unauthorized } from "./errors.ts";

/**
 * Verified identity of a calling service (architecture.md: short-lived signed
 * service tokens with caller, audience and scope claims). PL-000 only defines
 * the interface and a test double. PL-002 delivers the real verifier.
 */
export interface ServiceIdentity {
  readonly caller: string;
  readonly audience: string;
  readonly scopes: readonly string[];
  /** Expiry as epoch milliseconds. */
  readonly expiresAt: number;
}

export interface ServiceIdentityRequirement {
  /** Service that must be the token audience (the receiving service). */
  readonly audience: string;
  /** Every listed scope must be present. */
  readonly scopes?: readonly string[];
}

export type ServiceIdentityFailureReason =
  "malformed" | "expired" | "wrong-audience" | "missing-scope" | "unknown";

export class ServiceIdentityError extends Error {
  readonly reason: ServiceIdentityFailureReason;
  constructor(reason: ServiceIdentityFailureReason) {
    super(`Service identity rejected: ${reason}`);
    this.name = "ServiceIdentityError";
    this.reason = reason;
  }
}

export interface ServiceIdentityVerifier {
  /** Resolve the identity or reject with ServiceIdentityError. */
  verify(
    token: string,
    requirement: ServiceIdentityRequirement,
  ): Promise<ServiceIdentity>;
}

/** Shared claim checks so the double and the PL-002 verifier agree. */
export function assertIdentityMatches(
  identity: ServiceIdentity,
  requirement: ServiceIdentityRequirement,
  now: number,
): void {
  if (identity.expiresAt <= now) throw new ServiceIdentityError("expired");
  if (identity.audience !== requirement.audience) {
    throw new ServiceIdentityError("wrong-audience");
  }
  for (const scope of requirement.scopes ?? []) {
    if (!identity.scopes.includes(scope)) {
      throw new ServiceIdentityError("missing-scope");
    }
  }
}

/** Test double: tokens are looked up in a fixed table, no cryptography. */
export class InMemoryServiceIdentityVerifier implements ServiceIdentityVerifier {
  private readonly tokens = new Map<string, ServiceIdentity>();
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  /** Register a token and return it, for use in tests. */
  issue(token: string, identity: ServiceIdentity): string {
    this.tokens.set(token, identity);
    return token;
  }

  revoke(token: string): void {
    this.tokens.delete(token);
  }

  verify(
    token: string,
    requirement: ServiceIdentityRequirement,
  ): Promise<ServiceIdentity> {
    const identity = this.tokens.get(token);
    if (!identity) return Promise.reject(new ServiceIdentityError("unknown"));
    try {
      assertIdentityMatches(identity, requirement, this.now());
    } catch (error) {
      return Promise.reject(error as Error);
    }
    return Promise.resolve(identity);
  }
}

/**
 * Guard for `/internal/v1` routes. Reads `Authorization: Bearer <token>`,
 * verifies it and stores the identity in `res.locals.serviceIdentity`.
 * Missing or malformed token gives 401, a valid token with the wrong
 * audience or scope gives 403. Reasons are not returned to the caller.
 */
export function requireServiceIdentity(
  verifier: ServiceIdentityVerifier,
  requirement: ServiceIdentityRequirement,
) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const header = req.header("authorization") ?? "";
    const match = /^Bearer\s+(\S+)$/i.exec(header);
    if (!match?.[1]) {
      next(unauthorized("A service token is required."));
      return;
    }
    verifier.verify(match[1], requirement).then(
      (identity) => {
        res.locals["serviceIdentity"] = identity;
        next();
      },
      (error: unknown) => {
        const reason =
          error instanceof ServiceIdentityError ? error.reason : "unknown";
        const forbiddenReasons: ServiceIdentityFailureReason[] = [
          "wrong-audience",
          "missing-scope",
        ];
        next(
          forbiddenReasons.includes(reason)
            ? forbidden("The service is not allowed to call this endpoint.")
            : new AppError(
                401,
                "UNAUTHENTICATED",
                "The service token is not valid.",
              ),
        );
      },
    );
  };
}
