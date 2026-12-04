import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import { resolveChannelEnabled } from "../src/modules/notification/domain/preference-resolution.ts";

test("preference resolution respects user, organization and configured-default precedence", () => {
  const optionalBoolean = fc.option(fc.boolean(), { nil: undefined });
  fc.assert(
    fc.property(
      optionalBoolean,
      optionalBoolean,
      optionalBoolean,
      (user, org, fallback) => {
        const row = (enabled: boolean | undefined) =>
          enabled === undefined
            ? undefined
            : {
                category: "SYSTEM" as const,
                channel: "IN_APP" as const,
                enabled,
              };
        assert.equal(
          resolveChannelEnabled(
            "SYSTEM",
            "IN_APP",
            row(user),
            row(org),
            fallback,
          ),
          user ?? org ?? fallback ?? "POLICY_NOT_CONFIGURED",
        );
      },
    ),
  );
});
