import fc from "fast-check";
import { describe, expect, test } from "vitest";
import {
  DEFAULT_TIME_ZONE,
  FormatService,
  INTL_LOCALES,
  createFormatService,
} from "./format-service.ts";

describe("FormatService", () => {
  const service = createFormatService();

  test("defaults to Asia/Kolkata and honours a config override", () => {
    expect(service.timeZone).toBe(DEFAULT_TIME_ZONE);
    expect(new FormatService({ defaultTimeZone: "UTC" }).timeZone).toBe("UTC");
    expect(new FormatService({ defaultTimeZone: "Not/AZone" }).timeZone).toBe(
      DEFAULT_TIME_ZONE,
    );
  });

  test("maps locales to en-IN, gu-IN, hi-IN", () => {
    expect(INTL_LOCALES).toEqual({ en: "en-IN", gu: "gu-IN", hi: "hi-IN" });
  });

  test("displays UTC instants in Asia/Kolkata", () => {
    expect(service.formatTime("2025-01-01T00:00:00Z", "en")).toMatch(/5:30/);
    const utc = new FormatService({ defaultTimeZone: "UTC" });
    expect(utc.formatTime("2025-01-01T00:00:00Z", "en")).toMatch(/12:00/);
  });

  test("formats dates, numbers and relative times per locale", () => {
    const iso = "2025-03-05T10:00:00Z";
    const outputs = (["en", "gu", "hi"] as const).map((l) =>
      service.formatDate(iso, l),
    );
    expect(new Set(outputs).size).toBe(3);
    expect(service.formatDateTime(iso, "hi")).not.toBe("");
    expect(service.formatNumber(1234567.5, "en")).toBe("12,34,567.5");
    const now = new Date("2025-01-01T00:00:00Z");
    expect(service.formatRelativeTime("2025-01-01T02:00:00Z", "en", now)).toBe(
      "in 2 hours",
    );
    expect(service.formatRelativeTime("2024-12-31T00:00:00Z", "en", now)).toBe(
      "yesterday",
    );
  });

  test("rejects non-UTC strings at the boundary", () => {
    expect(service.parseUtc("2025-01-01T00:00:00Z")?.toISOString()).toBe(
      "2025-01-01T00:00:00.000Z",
    );
    expect(service.parseUtc("2025-01-01T05:30:00+05:30")).toBeNull();
    expect(service.parseUtc("2025-01-01")).toBeNull();
    expect(service.parseUtc("2025-13-45T00:00:00Z")).toBeNull();
    expect(() => service.formatDate("nonsense", "en")).toThrow(RangeError);
  });

  test("converts local input to UTC and back", () => {
    expect(service.localInputToUtc("2025-01-01T05:30")).toBe(
      "2025-01-01T00:00:00.000Z",
    );
    expect(service.utcToLocalInput("2025-01-01T00:00:00Z")).toBe(
      "2025-01-01T05:30",
    );
    expect(service.localInputToUtc("2025-02-30T10:00")).toBeNull();
    expect(service.localInputToUtc("garbage")).toBeNull();
    expect(service.utcToLocalInput("garbage")).toBeNull();
    expect(service.toUtcIso(new Date(0))).toBe("1970-01-01T00:00:00.000Z");
  });

  test("handles a DST zone", () => {
    const ny = new FormatService({ defaultTimeZone: "America/New_York" });
    expect(ny.localInputToUtc("2025-07-01T08:00")).toBe(
      "2025-07-01T12:00:00.000Z",
    );
    expect(ny.localInputToUtc("2025-01-01T08:00")).toBe(
      "2025-01-01T13:00:00.000Z",
    );
  });

  test("property: UTC -> local input -> UTC round-trips at minute precision", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: Date.UTC(2000, 0, 1), max: Date.UTC(2100, 0, 1) }),
        (ms) => {
          const minute = Math.floor(ms / 60000) * 60000;
          const iso = new Date(minute).toISOString();
          const local = service.utcToLocalInput(iso);
          expect(local).not.toBeNull();
          expect(service.localInputToUtc(local as string)).toBe(iso);
        },
      ),
    );
  });
});
