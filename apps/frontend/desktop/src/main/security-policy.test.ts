import { describe, expect, it } from "vitest";
import {
  buildContentSecurityPolicy,
  decidePermission,
  shouldDenyWebviewAttach,
  withContentSecurityPolicy,
} from "./security-policy.ts";

const allowed = {
  appOrigin: "app://pantryloop",
  apiOrigin: "https://api.example.test",
};

describe("security policy", () => {
  it("denies every permission with the empty allowlist", () => {
    for (const p of [
      "media",
      "geolocation",
      "notifications",
      "openExternal",
      "",
    ]) {
      expect(decidePermission(p)).toBe(false);
    }
  });

  it("grants only explicitly allowlisted permissions", () => {
    expect(decidePermission("clipboard-read", ["clipboard-read"])).toBe(true);
    expect(decidePermission("media", ["clipboard-read"])).toBe(false);
  });

  it("always denies webview attachment", () => {
    expect(shouldDenyWebviewAttach()).toBe(true);
  });

  it("builds the CSP with required directives and limited connect-src", () => {
    const csp = buildContentSecurityPolicy(allowed);
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain(
      "connect-src 'self' app://pantryloop https://api.example.test",
    );
  });

  it("omits the API origin when none is configured", () => {
    const csp = buildContentSecurityPolicy({ appOrigin: "app://pantryloop" });
    expect(csp).toContain("connect-src 'self' app://pantryloop");
    expect(csp).not.toContain("undefined");
  });

  it("replaces an existing CSP header of any case and keeps others", () => {
    const out = withContentSecurityPolicy(
      { "content-security-policy": ["default-src *"], "X-Other": ["1"] },
      allowed,
    );
    expect(
      Object.keys(out).filter(
        (k) => k.toLowerCase() === "content-security-policy",
      ),
    ).toHaveLength(1);
    expect(out["Content-Security-Policy"]?.[0]).toContain("default-src 'self'");
    expect(out["X-Other"]).toEqual(["1"]);
  });
});
