import type { RuntimeConfig } from "@pantryloop/frontend/shared/models";
import type { SupportedLocale } from "./locales.ts";

/** Time zone used for display when Runtime_Config does not override it (Requirement 13.7). */
export const DEFAULT_TIME_ZONE = "Asia/Kolkata";

/** BCP 47 tags passed to `Intl` for each supported locale (Requirement 13.7). */
export const INTL_LOCALES: Readonly<Record<SupportedLocale, string>> = {
  en: "en-IN",
  gu: "gu-IN",
  hi: "hi-IN",
};

export type FormatServiceConfig = Pick<RuntimeConfig, "defaultTimeZone">;

export type DateStyle = "short" | "medium" | "long";

/** Strict UTC instant: `YYYY-MM-DDTHH:mm[:ss[.fff]]Z`. */
const UTC_ISO_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?Z$/;
/** Local date-time as produced by `<input type="datetime-local">`. */
const LOCAL_INPUT_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;

const RELATIVE_UNITS: readonly (readonly [
  Intl.RelativeTimeFormatUnit,
  number,
])[] = [
  ["year", 365 * 24 * 3600],
  ["month", 30 * 24 * 3600],
  ["day", 24 * 3600],
  ["hour", 3600],
  ["minute", 60],
  ["second", 1],
];

function isValidTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** Offset in ms of `zone` from UTC at the given instant (positive east of UTC). */
function zoneOffsetMs(zone: string, instantMs: number): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    numberingSystem: "latn",
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(instantMs));
  const get = (type: string): number =>
    Number(parts.find((part) => part.type === type)?.value);
  const asUtc = Date.UTC(
    get("year"),
    get("month") - 1,
    get("day"),
    get("hour"),
    get("minute"),
    get("second"),
  );
  return asUtc - Math.floor(instantMs / 1000) * 1000;
}

function pad(value: number, width = 2): string {
  return String(value).padStart(width, "0");
}

/**
 * Formats dates, times, numbers and relative times with `Intl`, and converts between
 * UTC API timestamps and local time only at the display/input boundary
 * (Requirements 13.7, 13.8). Framework-free; the locale is a call argument.
 */
export class FormatService {
  readonly timeZone: string;

  constructor(config?: Partial<FormatServiceConfig>) {
    const zone = config?.defaultTimeZone;
    this.timeZone =
      zone !== undefined && isValidTimeZone(zone) ? zone : DEFAULT_TIME_ZONE;
  }

  // ----- UTC boundary -----

  /** Parses an API timestamp. Returns `null` unless it is a valid UTC ISO 8601 string ending in `Z`. */
  parseUtc(value: string): Date | null {
    if (!UTC_ISO_PATTERN.test(value)) {
      return null;
    }
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  }

  /** Emits a UTC ISO 8601 string for the API. */
  toUtcIso(date: Date): string {
    return date.toISOString();
  }

  /** Converts a local wall-clock input value in the display zone to a UTC ISO string, or `null` if invalid. */
  localInputToUtc(value: string): string | null {
    const match = LOCAL_INPUT_PATTERN.exec(value);
    if (match === null) {
      return null;
    }
    const [, y, mo, d, h, mi, s] = match;
    const fields = [
      Number(y),
      Number(mo),
      Number(d),
      Number(h),
      Number(mi),
      Number(s ?? 0),
    ] as const;
    const wall = Date.UTC(
      fields[0],
      fields[1] - 1,
      fields[2],
      fields[3],
      fields[4],
      fields[5],
    );
    const check = new Date(wall);
    if (
      Number.isNaN(wall) ||
      check.getUTCMonth() !== fields[1] - 1 ||
      check.getUTCDate() !== fields[2] ||
      check.getUTCHours() !== fields[3] ||
      check.getUTCMinutes() !== fields[4]
    ) {
      return null;
    }
    let utc = wall - zoneOffsetMs(this.timeZone, wall);
    const corrected = wall - zoneOffsetMs(this.timeZone, utc);
    if (corrected !== utc) {
      utc = corrected;
    }
    return new Date(utc).toISOString();
  }

  /** Converts a UTC API timestamp to a `YYYY-MM-DDTHH:mm` value in the display zone for a date-time input. */
  utcToLocalInput(value: string): string | null {
    const date = this.parseUtc(value);
    if (date === null) {
      return null;
    }
    const local = new Date(
      date.getTime() + zoneOffsetMs(this.timeZone, date.getTime()),
    );
    return (
      `${pad(local.getUTCFullYear(), 4)}-${pad(local.getUTCMonth() + 1)}-${pad(local.getUTCDate())}` +
      `T${pad(local.getUTCHours())}:${pad(local.getUTCMinutes())}`
    );
  }

  // ----- Display -----

  formatDate(
    value: Date | string,
    locale: SupportedLocale,
    style: DateStyle = "medium",
  ): string {
    return this.dateTimeFormat(locale, { dateStyle: style }).format(
      this.toDate(value),
    );
  }

  formatTime(value: Date | string, locale: SupportedLocale): string {
    return this.dateTimeFormat(locale, { timeStyle: "short" }).format(
      this.toDate(value),
    );
  }

  formatDateTime(
    value: Date | string,
    locale: SupportedLocale,
    style: DateStyle = "medium",
  ): string {
    return this.dateTimeFormat(locale, {
      dateStyle: style,
      timeStyle: "short",
    }).format(this.toDate(value));
  }

  formatNumber(
    value: number,
    locale: SupportedLocale,
    options?: Intl.NumberFormatOptions,
  ): string {
    return new Intl.NumberFormat(INTL_LOCALES[locale], options).format(value);
  }

  /** Formats `value` relative to `now` (defaults to the current time), e.g. "in 2 hours". */
  formatRelativeTime(
    value: Date | string,
    locale: SupportedLocale,
    now: Date = new Date(),
  ): string {
    const diffSeconds = Math.round(
      (this.toDate(value).getTime() - now.getTime()) / 1000,
    );
    const abs = Math.abs(diffSeconds);
    const [unit, size] = RELATIVE_UNITS.find(
      ([, seconds]) => abs >= seconds,
    ) ?? ["second", 1];
    const formatter = new Intl.RelativeTimeFormat(INTL_LOCALES[locale], {
      numeric: "auto",
    });
    return formatter.format(Math.trunc(diffSeconds / size), unit);
  }

  private dateTimeFormat(
    locale: SupportedLocale,
    options: Intl.DateTimeFormatOptions,
  ): Intl.DateTimeFormat {
    return new Intl.DateTimeFormat(INTL_LOCALES[locale], {
      ...options,
      timeZone: this.timeZone,
    });
  }

  private toDate(value: Date | string): Date {
    if (value instanceof Date) {
      return value;
    }
    const parsed = this.parseUtc(value);
    if (parsed === null) {
      throw new RangeError("Expected a UTC ISO 8601 timestamp");
    }
    return parsed;
  }
}

export function createFormatService(
  config?: Partial<FormatServiceConfig>,
): FormatService {
  return new FormatService(config);
}
