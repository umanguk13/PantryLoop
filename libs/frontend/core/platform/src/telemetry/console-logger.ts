/**
 * Structured JSON console logger (Requirements 29.6, 33.5).
 * One JSON object per line. Message and context are redacted by the shared
 * `redact` function. Carries the request correlation ID.
 */
import { redact, redactString } from "@pantryloop/frontend/shared/utilities";

export const LOG_LEVELS = ["debug", "info", "warn", "error"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export interface LogContext {
  readonly [key: string]: unknown;
}

export interface Logger {
  debug(message: string, context?: LogContext): void;
  info(message: string, context?: LogContext): void;
  warn(message: string, context?: LogContext): void;
  error(message: string, context?: LogContext): void;
}

export interface ConsoleLike {
  debug(line: string): void;
  info(line: string): void;
  warn(line: string): void;
  error(line: string): void;
}

export interface ConsoleLoggerOptions {
  /** Defaults to the global `console`. */
  readonly output?: ConsoleLike;
  /** Returns the current request correlation ID, when there is one. */
  readonly getCorrelationId?: () => string | undefined;
  /** Epoch milliseconds source. Defaults to `Date.now`. */
  readonly now?: () => number;
}

export function createConsoleLogger(
  options: ConsoleLoggerOptions = {},
): Logger {
  const output: ConsoleLike = options.output ?? console;
  const now = options.now ?? Date.now;

  const log = (
    level: LogLevel,
    message: string,
    context?: LogContext,
  ): void => {
    try {
      const safeContext = context === undefined ? undefined : redact(context);
      const correlationId = options.getCorrelationId?.();
      const record = {
        timestamp: new Date(now()).toISOString(),
        level,
        message: redactString(String(message)),
        ...(correlationId === undefined
          ? {}
          : { correlationId: redactString(correlationId) }),
        ...(safeContext === undefined ? {} : { context: safeContext }),
      };
      output[level](JSON.stringify(record));
    } catch {
      // Logging must never break the application.
    }
  };

  return {
    debug: (message, context) => log("debug", message, context),
    info: (message, context) => log("info", message, context),
    warn: (message, context) => log("warn", message, context),
    error: (message, context) => log("error", message, context),
  };
}
