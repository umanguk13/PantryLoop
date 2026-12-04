import type { ErrorEnvelope } from "@pantryloop/contracts";
import type { NextFunction, Request, Response } from "express";
import { ZodError } from "zod";
import { correlationIdOf } from "./correlation.ts";
import type { Logger } from "./logger.ts";

/**
 * An expected failure with a stable code and a safe message. The message is
 * returned to clients, so it must never contain private data.
 */
export class AppError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details: Record<string, unknown> | undefined;

  constructor(
    status: number,
    code: string,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "AppError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const badRequest = (
  message: string,
  details?: Record<string, unknown>,
) => new AppError(400, "VALIDATION_FAILED", message, details);
export const unauthorized = (message = "Authentication is required.") =>
  new AppError(401, "UNAUTHENTICATED", message);
export const tokenExpired = (message = "The access token has expired.") =>
  new AppError(401, "TOKEN_EXPIRED", message);
export const authProviderUnavailable = (
  message = "Authentication is temporarily unavailable.",
) => new AppError(503, "AUTH_PROVIDER_UNAVAILABLE", message);
export const rateLimited = (
  message = "Too many requests. Try again later.",
  details?: Record<string, unknown>,
) => new AppError(429, "RATE_LIMITED", message, details);
export const forbidden = (message = "You are not allowed to do this.") =>
  new AppError(403, "FORBIDDEN", message);
export const organizationSuspended = (
  message = "The organization is suspended.",
) => new AppError(403, "ORGANIZATION_SUSPENDED", message);
export const notFound = (message = "The resource was not found.") =>
  new AppError(404, "NOT_FOUND", message);

/**
 * Stable code for a downstream error response whose body is not the error envelope
 * (PL-002 R55, proposal OD-13). The message never carries downstream content.
 */
export const UPSTREAM_INVALID_RESPONSE_CODE = "UPSTREAM_INVALID_RESPONSE";
export const upstreamInvalidResponse = (
  message = "The service returned an invalid response.",
) => new AppError(502, UPSTREAM_INVALID_RESPONSE_CODE, message);

/**
 * `res.locals` key for the matched route template (for example `/api/v1/donations/{id}`).
 * When set, `errorHandler` logs it instead of the expanded request path (PL-002 R63).
 */
export const ROUTE_TEMPLATE_LOCALS_KEY = "routeTemplate";

const GENERIC_MESSAGE = "An unexpected error occurred.";

export function buildErrorEnvelope(
  code: string,
  message: string,
  correlationId: string,
  details?: Record<string, unknown>,
): ErrorEnvelope {
  return {
    error: {
      code,
      message,
      correlationId,
      ...(details === undefined ? {} : { details }),
    },
  };
}

interface Mapped {
  status: number;
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

function mapError(error: unknown): Mapped {
  if (error instanceof AppError) {
    return {
      status: error.status,
      code: error.code,
      message: error.message,
      ...(error.details === undefined ? {} : { details: error.details }),
    };
  }
  if (error instanceof ZodError) {
    // Field paths and rule messages only. Never echo the submitted values.
    return {
      status: 400,
      code: "VALIDATION_FAILED",
      message: "The request is invalid.",
      details: {
        issues: error.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
        })),
      },
    };
  }
  // body-parser style errors carry a 4xx status and a safe `type`.
  const status = (error as { status?: unknown } | null)?.status;
  if (typeof status === "number" && status >= 400 && status < 500) {
    return {
      status,
      code: status === 413 ? "PAYLOAD_TOO_LARGE" : "BAD_REQUEST",
      message: "The request could not be processed.",
    };
  }
  return { status: 500, code: "INTERNAL_ERROR", message: GENERIC_MESSAGE };
}

export function notFoundHandler() {
  return (_req: Request, _res: Response, next: NextFunction): void => {
    next(notFound("The route was not found."));
  };
}

/**
 * Terminal Express error handler. Always answers with the contracts error
 * envelope. Unknown errors become INTERNAL_ERROR with a generic message, and
 * stack traces are never sent. The error is logged through the redacting logger.
 */
export function errorHandler(logger: Logger) {
  return (
    error: unknown,
    req: Request,
    res: Response,
    next: NextFunction,
  ): void => {
    if (res.headersSent) {
      next(error);
      return;
    }
    const mapped = mapError(error);
    const correlationId = correlationIdOf(res);
    const template: unknown = res.locals[ROUTE_TEMPLATE_LOCALS_KEY];
    const fields = {
      method: req.method,
      // A route template (set by a gateway) keeps expanded path parameters out of the log.
      path: typeof template === "string" ? template : req.path,
      status: mapped.status,
      code: mapped.code,
    };
    if (mapped.status >= 500)
      logger.error("Request failed", { ...fields, err: error });
    else logger.warn("Request failed", fields);
    res
      .status(mapped.status)
      .json(
        buildErrorEnvelope(
          mapped.code,
          mapped.message,
          correlationId,
          mapped.details,
        ),
      );
  };
}
