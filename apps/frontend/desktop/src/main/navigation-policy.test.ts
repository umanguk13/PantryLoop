import { describe, expect, it } from "vitest";
import {
  decideNavigation,
  decideWindowOpen,
  isAllowedExternalLink,
  parseApiOrigin,
} from "./navigation-policy.ts";

const allowed = {
  appOrigin: "app://pantryloop",
  apiOrigin: "https://api.pantryloop.test",
};

describe("decideNavigation (Requirement 26.4)", () => {
  it("allows the application and API origins", () => {
    expect(decideNavigation("app://pantryloop/donations", allowed)).toBe(
      "allow",
    );
    expect(
      decideNavigation("https://api.pantryloop.test/api/v1/me", allowed),
    ).toBe("allow");
  });

  it.each([
    "https://evil.example/",
    "https://api.pantryloop.test.evil.example/",
    "http://api.pantryloop.test/",
    "https://api.pantryloop.test:8443/",
    "app://other/",
    "app://pantryloop.evil/",
    "file:///etc/passwd",
    "javascript:alert(1)",
    "data:text/html,x",
    "about:blank",
    "not a url",
    "",
  ])("cancels %s", (url) => {
    expect(decideNavigation(url, allowed)).toBe("cancel");
  });

  it("allows only the app origin when no API origin is configured", () => {
    expect(
      decideNavigation("https://api.pantryloop.test/", {
        appOrigin: "app://pantryloop",
      }),
    ).toBe("cancel");
  });
});

describe("decideWindowOpen (Requirement 26.3)", () => {
  it("always denies, and routes https links to the external browser", () => {
    expect(decideWindowOpen("https://example.org/help")).toEqual({
      action: "deny",
      openExternal: "https://example.org/help",
    });
  });

  it.each([
    "http://example.org/",
    "app://pantryloop/x",
    "file:///c:/x",
    "javascript:alert(1)",
    "https://user:pw@example.org/",
    "nonsense",
  ])("denies %s without opening it externally", (url) => {
    expect(decideWindowOpen(url)).toEqual({ action: "deny" });
  });
});

describe("isAllowedExternalLink", () => {
  it("accepts plain https and rejects other schemes", () => {
    expect(isAllowedExternalLink("https://example.org")).toBe(true);
    expect(isAllowedExternalLink("mailto:a@b.c")).toBe(false);
  });
});

describe("parseApiOrigin", () => {
  it("accepts https and loopback http, rejects the rest", () => {
    expect(parseApiOrigin("https://api.pantryloop.test/api/v1")).toBe(
      "https://api.pantryloop.test",
    );
    expect(parseApiOrigin("http://localhost:3000")).toBe(
      "http://localhost:3000",
    );
    expect(parseApiOrigin("http://api.pantryloop.test")).toBeUndefined();
    expect(parseApiOrigin("garbage")).toBeUndefined();
    expect(parseApiOrigin(undefined)).toBeUndefined();
  });
});
