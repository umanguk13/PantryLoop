import { describe, expect, test } from "vitest";
import fc from "fast-check";
import { AUTH_STATES } from "@pantryloop/frontend/shared/models";
import type { AuthState } from "@pantryloop/frontend/shared/models";
import { PLATFORM_KINDS } from "@pantryloop/frontend/core/platform";
import {
  AUTH_STATE_TRANSITIONS,
  AUTH_TRANSITION_REASONS,
  CREDENTIAL_ENDING_FAILURES,
  SESSION_FAILURE_CODES,
  SESSION_STRATEGY_BY_PLATFORM,
  SESSION_STRATEGY_KINDS,
  canTransition,
  endsCredential,
  isValidSessionEvent,
  transitionRequiresReason,
  type SessionEvent,
} from "./index.ts";

const stateArb = fc.constantFrom<AuthState>(...AUTH_STATES);

describe("AuthState transitions", () => {
  test("every state has a transition entry and none point to themselves", () => {
    for (const state of AUTH_STATES) {
      expect(AUTH_STATE_TRANSITIONS[state]).toBeDefined();
      expect(canTransition(state, state)).toBe(false);
    }
  });

  test("the documented happy and failure paths are allowed", () => {
    expect(canTransition("initializing", "authenticated")).toBe(true);
    expect(canTransition("initializing", "unauthenticated")).toBe(true);
    expect(canTransition("unauthenticated", "authenticated")).toBe(true);
    expect(canTransition("authenticated", "refreshing")).toBe(true);
    expect(canTransition("refreshing", "authenticated")).toBe(true);
    expect(canTransition("refreshing", "unauthenticated")).toBe(true);
    expect(canTransition("authenticated", "reauthRequired")).toBe(true);
    expect(canTransition("reauthRequired", "authenticated")).toBe(true);
  });

  test("nothing returns to initializing and unauthenticated cannot refresh", () => {
    for (const state of AUTH_STATES)
      expect(canTransition(state, "initializing")).toBe(false);
    expect(canTransition("unauthenticated", "refreshing")).toBe(false);
    expect(canTransition("unauthenticated", "reauthRequired")).toBe(false);
  });

  test("property: a reason is required exactly for unauthenticated and reauthRequired", () => {
    fc.assert(
      fc.property(stateArb, (state) => {
        expect(transitionRequiresReason(state)).toBe(
          state === "unauthenticated" || state === "reauthRequired",
        );
      }),
    );
  });

  test("property: stateChanged events are valid only with a reason where required", () => {
    fc.assert(
      fc.property(
        stateArb,
        fc.option(fc.constantFrom(...AUTH_TRANSITION_REASONS), {
          nil: undefined,
        }),
        (state, reason) => {
          const event: SessionEvent =
            reason === undefined
              ? { type: "stateChanged", state }
              : { type: "stateChanged", state, reason };
          expect(isValidSessionEvent(event)).toBe(
            transitionRequiresReason(state) === (reason !== undefined),
          );
        },
      ),
    );
  });

  test("non-state events are always valid", () => {
    expect(
      isValidSessionEvent({
        type: "organizationSwitched",
        organizationId: "o1",
      }),
    ).toBe(true);
    expect(
      isValidSessionEvent({ type: "sessionEnded", reason: "refreshFailed" }),
    ).toBe(true);
    expect(
      isValidSessionEvent({
        type: "securityDegraded",
        securityLevel: "memoryOnly",
      }),
    ).toBe(true);
  });
});

describe("SessionStrategy contract constants", () => {
  test("every platform kind maps to exactly one distinct strategy kind", () => {
    expect(Object.keys(SESSION_STRATEGY_BY_PLATFORM).sort()).toEqual(
      [...PLATFORM_KINDS].sort(),
    );
    const kinds = Object.values(SESSION_STRATEGY_BY_PLATFORM);
    expect(new Set(kinds).size).toBe(kinds.length);
    for (const kind of kinds) expect(SESSION_STRATEGY_KINDS).toContain(kind);
  });

  test("credential-ending failures are failure codes; network errors keep the credential", () => {
    for (const code of CREDENTIAL_ENDING_FAILURES)
      expect(SESSION_FAILURE_CODES).toContain(code);
    expect(endsCredential("REFRESH_REUSED")).toBe(true);
    expect(endsCredential("REFRESH_REJECTED")).toBe(true);
    expect(endsCredential("NETWORK_ERROR")).toBe(false);
    expect(endsCredential("INVALID_CREDENTIALS")).toBe(false);
  });
});
