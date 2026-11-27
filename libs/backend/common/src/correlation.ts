import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { NextFunction, Request, Response } from "express";

export const CORRELATION_ID_HTTP_HEADER = "x-correlation-id";
export const CORRELATION_ID_AMQP_HEADER = "correlationId";

/** Same pattern as the error envelope schema in libs/contracts. */
const VALID_CORRELATION_ID = /^[A-Za-z0-9._-]{1,128}$/;

const storage = new AsyncLocalStorage<{ correlationId: string }>();

export const generateCorrelationId = (): string => randomUUID();

/** Accept an inbound id only if it is safe to echo and to log. */
export function isValidCorrelationId(value: unknown): value is string {
  return typeof value === "string" && VALID_CORRELATION_ID.test(value);
}

/** Correlation ID of the current async context, if any. */
export function getCorrelationId(): string | undefined {
  return storage.getStore()?.correlationId;
}

export function runWithCorrelationId<T>(correlationId: string, fn: () => T): T {
  return storage.run({ correlationId }, fn);
}

/**
 * Express middleware. Uses the inbound x-correlation-id when valid, otherwise
 * generates one. Always sets it on the response and keeps it in async context.
 */
export function correlationIdMiddleware() {
  return (req: Request, res: Response, next: NextFunction): void => {
    const inbound = req.header(CORRELATION_ID_HTTP_HEADER);
    const correlationId = isValidCorrelationId(inbound)
      ? inbound
      : generateCorrelationId();
    res.locals["correlationId"] = correlationId;
    res.setHeader(CORRELATION_ID_HTTP_HEADER, correlationId);
    runWithCorrelationId(correlationId, next);
  };
}

/** Correlation ID for a request, falling back to the async context. */
export function correlationIdOf(res: Response): string {
  const local: unknown = res.locals["correlationId"];
  return isValidCorrelationId(local)
    ? local
    : (getCorrelationId() ?? generateCorrelationId());
}

export type AmqpHeaders = Readonly<Record<string, unknown>> | undefined;

/**
 * Read the `correlationId` AMQP header. Returns the id (generated=false) or a
 * new one (generated=true) when the header is missing or malformed. Handles
 * Buffer header values.
 */
export function extractAmqpCorrelationId(headers: AmqpHeaders): {
  correlationId: string;
  generated: boolean;
} {
  const raw = headers?.[CORRELATION_ID_AMQP_HEADER];
  const value = Buffer.isBuffer(raw) ? raw.toString("utf8") : raw;
  if (isValidCorrelationId(value)) {
    return { correlationId: value, generated: false };
  }
  return { correlationId: generateCorrelationId(), generated: true };
}

/** Headers to publish with a message. Defaults to the current context id. */
export function amqpCorrelationHeaders(
  correlationId: string | undefined = getCorrelationId(),
): Record<string, string> {
  return {
    [CORRELATION_ID_AMQP_HEADER]: correlationId ?? generateCorrelationId(),
  };
}
