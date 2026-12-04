import fc from "fast-check";
import { propertyParameters } from "@pantryloop/frontend-test-tools/property";
import { describe, expect, test } from "vitest";
import { createConsoleLogger } from "./console-logger.ts";
import {
  NOOP_TELEMETRY,
  createRedactingTelemetry,
  isRouteTemplate,
  type TelemetryEvent,
} from "./telemetry-port.ts";

describe("route templates", () => {
  test("accepts templates and rejects concrete URLs and identifiers", () => {
    for (const ok of [
      "/",
      "/donations",
      "/donations/:id/reserve",
      "/api/v1/donations/:donationId",
    ]) {
      expect(isRouteTemplate(ok)).toBe(true);
    }
    for (const bad of [
      "https://x.test/donations",
      "/donations/42",
      "/donations/3f2b8c1e-1111-4222-8333-944455556666",
      "/donations?id=1",
      "/donations/",
      "donations",
      "/a@b.com",
    ]) {
      expect(isRouteTemplate(bad)).toBe(false);
    }
  });
});

describe("redacting telemetry", () => {
  const collect = () => {
    const events: Record<string, unknown>[] = [];
    return {
      events,
      port: createRedactingTelemetry((e) => events.push({ ...e })),
    };
  };

  test("no-op default accepts events and does nothing", () => {
    expect(() =>
      NOOP_TELEMETRY.record({
        type: "navigation-timing",
        routeTemplate: "/",
        durationMs: 1,
      }),
    ).not.toThrow();
  });

  test("redacts sensitive text in events", () => {
    const { events, port } = collect();
    port.record({
      type: "ui-error",
      routeTemplate: "/donations/:id",
      errorName: "Error",
      message: "failed for jane@example.com with Bearer abc.def.ghi",
    });
    expect(events).toHaveLength(1);
    const text = JSON.stringify(events[0]);
    expect(text).not.toContain("jane@example.com");
    expect(text).not.toContain("abc.def.ghi");
  });

  test("drops unknown event types and concrete URLs", () => {
    const { events, port } = collect();
    port.record({
      type: "page-view",
      routeTemplate: "/",
    } as unknown as TelemetryEvent);
    port.record({
      type: "navigation-timing",
      routeTemplate: "/donations/123",
      durationMs: 5,
    });
    expect(events).toHaveLength(0);
  });

  test("a failing sink never throws to the caller", () => {
    const port = createRedactingTelemetry(() => {
      throw new Error("sink down");
    });
    expect(() =>
      port.record({
        type: "i18n-missing-key",
        translationKey: "a.b",
        locale: "gu",
      }),
    ).not.toThrow();
  });

  test("property: delivered events never contain an email address", () => {
    fc.assert(
      fc.property(fc.emailAddress(), (email) => {
        const { events, port } = collect();
        port.record({
          type: "ui-error",
          routeTemplate: "/x",
          errorName: "E",
          message: `contact ${email} now`,
        });
        return !JSON.stringify(events).includes(email);
      }),
      propertyParameters(),
    );
  });
});

describe("console logger", () => {
  const capture = () => {
    const lines: Record<"debug" | "info" | "warn" | "error", string[]> = {
      debug: [],
      info: [],
      warn: [],
      error: [],
    };
    return {
      lines,
      output: {
        debug: (l: string) => lines.debug.push(l),
        info: (l: string) => lines.info.push(l),
        warn: (l: string) => lines.warn.push(l),
        error: (l: string) => lines.error.push(l),
      },
    };
  };

  test("writes one redacted JSON line carrying the correlation id", () => {
    const { lines, output } = capture();
    const logger = createConsoleLogger({
      output,
      getCorrelationId: () => "corr-123",
      now: () => 0,
    });
    logger.error("request failed", {
      accessToken: "secret-value",
      status: 500,
      note: "mail jane@example.com",
    });
    expect(lines.error).toHaveLength(1);
    const parsed = JSON.parse(lines.error[0] ?? "") as Record<string, unknown>;
    expect(parsed["correlationId"]).toBe("corr-123");
    expect(parsed["level"]).toBe("error");
    expect(parsed["timestamp"]).toBe("1970-01-01T00:00:00.000Z");
    expect(lines.error[0]).not.toContain("secret-value");
    expect(lines.error[0]).not.toContain("jane@example.com");
  });

  test("omits correlationId when none is available", () => {
    const { lines, output } = capture();
    createConsoleLogger({ output }).info("hello");
    expect(JSON.parse(lines.info[0] ?? "")).not.toHaveProperty("correlationId");
  });
});
