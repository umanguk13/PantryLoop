import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { isValidIpcSender, type IpcSenderEvent } from "./ipc-validation.ts";

// Feature: pl-001-frontend-foundation, Property 10: IPC sender validation accepts only the
// application's own main frame.
// **Validates: Requirements 27.2**

const APP = "app://pantryloop";
const RUNS = { numRuns: 200 };

const labelChars = fc.constantFrom(..."abcdefghij0123456789-".split(""));
const label = fc.string({ unit: labelChars, minLength: 1, maxLength: 8 });
const pathChars = fc.constantFrom(..."abcxyz019-_.".split(""));
const path = fc
  .array(fc.string({ unit: pathChars, minLength: 1, maxLength: 8 }), {
    maxLength: 3,
  })
  .map((segs) => `/${segs.join("/")}`);

// Frame URLs whose origin is exactly the application origin (a frame URL carries a path).
const exactOriginUrl = fc
  .tuple(path, fc.constantFrom("", "?a=1", "#f"))
  .map(([p, s]) => `${APP}${p}${s}`);

// Candidates that start with, end with, or embed the application origin, or differ from it.
const lookAlikeUrl = fc.oneof(
  label.map((l) => `${APP}.${l}/`),
  label.map((l) => `${APP}-${l}/`),
  label.map((l) => `${APP}@${l}.example/`),
  label.map((l) => `https://${l}.example/?o=${APP}`),
  label.map((l) => `https://${l}.example/${APP}`),
  label.map((l) => `https://${l}.example/`),
  label.map((l) => `${l}${APP}/`),
  label.map((l) => `http://pantryloop.${l}/`),
  label.map((l) => `app://${l}/`),
  label.map((l) => `https://pantryloop/${l}`),
  fc.string({ maxLength: 20 }),
);

const candidateUrl = fc.oneof(exactOriginUrl, lookAlikeUrl);

function eventFor(url: string, isMainFrame: boolean): IpcSenderEvent {
  const frame = { url };
  const mainFrame = isMainFrame ? frame : { url };
  return { senderFrame: frame, sender: { mainFrame } };
}

function hasExactAppOrigin(url: string): boolean {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.host}` === APP;
  } catch {
    return false;
  }
}

describe("Property 10: IPC sender validation", () => {
  it("accepts iff the sender is the own main frame and the origin equals the application origin", () => {
    fc.assert(
      fc.property(fc.boolean(), candidateUrl, (isMainFrame, url) => {
        const accepted = isValidIpcSender(eventFor(url, isMainFrame), APP);
        expect(accepted).toBe(isMainFrame && hasExactAppOrigin(url));
      }),
      RUNS,
    );
  });

  it("always accepts the main frame at the exact application origin", () => {
    fc.assert(
      fc.property(exactOriginUrl, (url) => {
        expect(isValidIpcSender(eventFor(url, true), APP)).toBe(true);
      }),
      RUNS,
    );
  });

  it("never accepts a sub-frame, even at the exact application origin", () => {
    fc.assert(
      fc.property(exactOriginUrl, (url) => {
        expect(isValidIpcSender(eventFor(url, false), APP)).toBe(false);
      }),
      RUNS,
    );
  });

  it("never accepts a look-alike origin from the main frame", () => {
    fc.assert(
      fc.property(
        lookAlikeUrl.filter((u) => !hasExactAppOrigin(u)),
        (url) => {
          expect(isValidIpcSender(eventFor(url, true), APP)).toBe(false);
        },
      ),
      RUNS,
    );
  });

  it("rejects a missing sender frame", () => {
    expect(
      isValidIpcSender({ senderFrame: null, sender: { mainFrame: {} } }, APP),
    ).toBe(false);
    expect(
      isValidIpcSender(
        { senderFrame: undefined, sender: { mainFrame: {} } },
        APP,
      ),
    ).toBe(false);
  });
});
