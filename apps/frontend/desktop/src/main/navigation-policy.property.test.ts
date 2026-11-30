import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { decideNavigation, decideWindowOpen } from "./navigation-policy.ts";

// Feature: pl-001-frontend-foundation, Property 11: Electron navigation policy allows only the
// application and API origins.
// **Validates: Requirements 26.3, 26.4**

const APP = "app://pantryloop";
const API = "https://api.pantryloop.test";
const allowed = { appOrigin: APP, apiOrigin: API };
const RUNS = { numRuns: 200 };

const pathChars = fc.constantFrom(..."abcxyz019-_.~%".split(""));
const path = fc
  .array(fc.string({ unit: pathChars, minLength: 0, maxLength: 8 }), {
    maxLength: 4,
  })
  .map((segs) => `/${segs.join("/")}`);
const suffix = fc.constantFrom("", "?a=1", "#frag", "?q=x#y");

const sameOriginUrl = fc
  .tuple(fc.constantFrom(APP, API), path, suffix)
  .map(([origin, p, s]) => `${origin}${p}${s}`);

const labelChars = fc.constantFrom(..."abcdefghij0123456789".split(""));
const label = fc.string({ unit: labelChars, minLength: 1, maxLength: 8 });

// Look-alikes: contain an allowed origin as a substring or differ in one origin component.
const lookAlikeUrl = fc.oneof(
  fc
    .tuple(label, path)
    .map(([l, p]) => `https://api.pantryloop.test.${l}.example${p}`),
  fc
    .tuple(label, path)
    .map(([l, p]) => `https://${l}.api.pantryloop.test.example${p}`),
  fc.tuple(label, path).map(([l, p]) => `app://pantryloop.${l}${p}`),
  fc.tuple(label, path).map(([l, p]) => `app://${l}pantryloop${p}`),
  fc
    .tuple(label, path)
    .map(([l, p]) => `https://evil.example/${l}?next=${APP}${p}`),
  fc
    .tuple(label, path)
    .map(([l, p]) => `https://evil.example/${l}?next=${API}${p}`),
  fc
    .tuple(label, path)
    .map(([l, p]) => `https://api.pantryloop.test@evil.example${p}#${l}`),
  fc.tuple(label, path).map(([, p]) => `http://api.pantryloop.test${p}`),
  fc.tuple(label, path).map(([, p]) => `https://api.pantryloop.test:8443${p}`),
  fc.tuple(label, path).map(([, p]) => `https://pantryloop${p}`),
);

const otherUrl = fc.oneof(
  fc.webUrl().filter((u) => new URL(u).origin !== API),
  fc.string(),
  fc.constantFrom(
    "file:///etc/passwd",
    "javascript:alert(1)",
    "data:text/html,x",
    "about:blank",
  ),
);

describe("Property 11: navigation policy", () => {
  it("allows every URL whose origin equals the app or API origin", () => {
    fc.assert(
      fc.property(sameOriginUrl, (url) => {
        expect(decideNavigation(url, allowed)).toBe("allow");
      }),
      RUNS,
    );
  });

  it("cancels look-alike origins that contain an allowed origin", () => {
    fc.assert(
      fc.property(lookAlikeUrl, (url) => {
        expect(decideNavigation(url, allowed)).toBe("cancel");
      }),
      RUNS,
    );
  });

  it("cancels every other URL", () => {
    fc.assert(
      fc.property(otherUrl, (url) => {
        expect(decideNavigation(url, allowed)).toBe("cancel");
      }),
      RUNS,
    );
  });

  it("denies window.open for every URL, allowed origins included", () => {
    fc.assert(
      fc.property(fc.oneof(sameOriginUrl, lookAlikeUrl, otherUrl), (url) => {
        expect(decideWindowOpen(url).action).toBe("deny");
      }),
      RUNS,
    );
  });
});
