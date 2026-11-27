import { getCorrelationId } from "./correlation.ts";
import { redact, redactString } from "./redaction.ts";

export type LogLevel = "debug" | "info" | "warn" | "error";
export type LogLevelSetting = LogLevel | "silent";

const ORDER: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

export type LogFields = Readonly<Record<string, unknown>>;

export interface Logger {
  debug(msg: string, fields?: LogFields): void;
  info(msg: string, fields?: LogFields): void;
  warn(msg: string, fields?: LogFields): void;
  error(msg: string, fields?: LogFields): void;
  child(fields: LogFields): Logger;
}

export interface LoggerOptions {
  readonly service: string;
  readonly level?: LogLevelSetting;
  /** One JSON line per call. Defaults to stdout. */
  readonly write?: (line: string) => void;
  readonly now?: () => Date;
}

/** Keys the logger owns. Caller fields cannot overwrite them. An explicit correlationId field (for example from an AMQP consumer) is allowed and overrides the async context. */
const RESERVED = new Set(["level", "time", "service", "msg"]);

export function createLogger(
  options: LoggerOptions,
  bound: LogFields = {},
): Logger {
  const threshold =
    options.level === "silent" ? Infinity : ORDER[options.level ?? "info"];
  const write =
    options.write ?? ((line: string) => process.stdout.write(`${line}\n`));
  const now = options.now ?? (() => new Date());

  const emit = (level: LogLevel, msg: string, fields?: LogFields): void => {
    if (ORDER[level] < threshold) return;
    const safe = redact({ ...bound, ...fields }) as Record<string, unknown>;
    for (const key of RESERVED) delete safe[key];
    const correlationId = getCorrelationId();
    const entry: Record<string, unknown> = {
      level,
      time: now().toISOString(),
      service: options.service,
      msg: redactString(msg),
      ...(correlationId === undefined ? {} : { correlationId }),
      ...safe,
    };
    write(JSON.stringify(entry));
  };

  return {
    debug: (msg, fields) => emit("debug", msg, fields),
    info: (msg, fields) => emit("info", msg, fields),
    warn: (msg, fields) => emit("warn", msg, fields),
    error: (msg, fields) => emit("error", msg, fields),
    child: (fields) => createLogger(options, { ...bound, ...fields }),
  };
}
