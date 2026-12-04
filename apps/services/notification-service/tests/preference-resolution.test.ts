import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveChannelEnabled } from "../src/modules/notification/domain/preference-resolution.ts";

const preference = (enabled: boolean) => ({
  category: "SYSTEM" as const,
  channel: "IN_APP" as const,
  enabled,
});

test("user preference overrides organization preference and default", () => {
  assert.equal(
    resolveChannelEnabled(
      "SYSTEM",
      "IN_APP",
      preference(false),
      preference(true),
      true,
    ),
    false,
  );
  assert.equal(
    resolveChannelEnabled(
      "SYSTEM",
      "IN_APP",
      preference(true),
      preference(false),
      false,
    ),
    true,
  );
});

test("organization preference precedes the default, and missing policy fails closed", () => {
  assert.equal(
    resolveChannelEnabled(
      "SYSTEM",
      "IN_APP",
      undefined,
      preference(false),
      true,
    ),
    false,
  );
  assert.equal(
    resolveChannelEnabled("SYSTEM", "IN_APP", undefined, undefined, false),
    false,
  );
  assert.equal(
    resolveChannelEnabled("SYSTEM", "IN_APP", undefined, undefined, undefined),
    "POLICY_NOT_CONFIGURED",
  );
});

test("a preference for another category is not accidentally applied", () => {
  assert.throws(() =>
    resolveChannelEnabled(
      "VERIFICATION",
      "IN_APP",
      preference(true),
      undefined,
      undefined,
    ),
  );
});
