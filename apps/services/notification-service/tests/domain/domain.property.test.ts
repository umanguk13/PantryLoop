// Optional property tests (tasks 2.6, 2.7, 2.8). Properties 2, 4, 5 and 9 of design.md.
// Property 3 (preference suppression creates no Notification) is exercised at the
// source-event handler level in tests/integration/handle-source-event.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import { findPrivateData } from "@pantryloop/contracts";
import { buildDeepLink } from "../../src/modules/notification/domain/deep-link.ts";
import { NOTIFICATION_TYPE_CATALOG } from "../../src/modules/notification/domain/notification-type-catalog.ts";
import { isRoleTargeted } from "../../src/modules/notification/domain/role-target.ts";
import { renderTemplate } from "../../src/modules/notification/domain/template-rendering.ts";
import { validateTemplate } from "../../src/modules/notification/domain/validate-template.ts";
import type { PlatformRole } from "../../src/modules/notification/domain/notification-types.ts";

const ALL_ROLES: readonly PlatformRole[] = [
  "PLATFORM_ADMIN",
  "DONOR_ADMIN",
  "DONOR_STAFF",
  "NGO_ADMIN",
  "NGO_STAFF",
  "DELIVERY_ADMIN",
  "DELIVERY_OPERATOR",
];

const definitionArb = fc.constantFrom(...NOTIFICATION_TYPE_CATALOG);
const identifierArb = fc.stringMatching(/^[A-Za-z0-9._~-]{1,64}$/);
const literalTextArb = fc.stringMatching(/^[A-Za-z][A-Za-z ]{0,39}$/);

test("Property 2: role targeting is exactly the declared set", () => {
  fc.assert(
    fc.property(definitionArb, (def) => {
      const targeted = new Set(
        ALL_ROLES.filter((role) => isRoleTargeted(def, role)),
      );
      assert.deepEqual(targeted, new Set(def.roleTarget));
      assert.ok(!targeted.has("PLATFORM_ADMIN"));
    }),
  );
});

test("Property 4: template rendering is deterministic and allow-list-bound", () => {
  fc.assert(
    fc.property(
      definitionArb,
      literalTextArb,
      literalTextArb,
      identifierArb,
      (def, prefix, suffix, value) => {
        const fields = [...def.allowedPlaceholderFields];
        const template = {
          titlePattern: `${prefix}{${fields[0] ?? ""}}`,
          bodyPattern: fields.map((name) => `{${name}}`).join(" ") + suffix,
        };
        assert.deepEqual(validateTemplate(def, template), { valid: true });
        const placeholders = Object.fromEntries(
          fields.map((name) => [name, value]),
        );
        const first = renderTemplate(template, placeholders);
        assert.deepEqual(renderTemplate(template, placeholders), first);
        assert.ok(first.title.startsWith(prefix));
        assert.ok(first.title.endsWith(value));
        // A placeholder outside the allow-list never validates.
        const outside = validateTemplate(def, {
          titlePattern: template.titlePattern,
          bodyPattern: "{notOnTheAllowList}",
        });
        assert.equal(outside.valid, false);
      },
    ),
  );
});

test("Property 5: deep links never carry a forbidden field or free text", () => {
  fc.assert(
    fc.property(definitionArb, identifierArb, (def, value) => {
      const placeholders = Object.fromEntries(
        [...def.allowedPlaceholderFields].map((name) => [name, value]),
      );
      const link = buildDeepLink(def, placeholders);
      assert.equal(typeof link, "string");
      if (typeof link === "string") {
        assert.deepEqual(findPrivateData({ deepLink: link }), []);
        assert.ok(!/\s/.test(link));
        assert.ok(!link.includes("?") && !link.includes("#"));
      }
      // Any whitespace-carrying value is rejected for a path-segment placeholder.
      if (def.deepLinkPattern.includes("{")) {
        const freeText = buildDeepLink(
          def,
          Object.fromEntries(
            [...def.allowedPlaceholderFields].map((name) => [
              name,
              `${value} ${value}`,
            ]),
          ),
        );
        assert.notEqual(typeof freeText, "string");
      }
    }),
  );
});

test("Property 9: stored content never carries private data when validation passes", () => {
  fc.assert(
    fc.property(
      definitionArb,
      literalTextArb,
      identifierArb,
      (def, literal, value) => {
        const fields = [...def.allowedPlaceholderFields];
        const template = {
          titlePattern: literal,
          bodyPattern: fields.map((name) => `{${name}}`).join(" and "),
        };
        const result = validateTemplate(def, template);
        assert.deepEqual(result, { valid: true });
        const placeholders = Object.fromEntries(
          fields.map((name) => [name, value]),
        );
        const rendered = renderTemplate(template, placeholders);
        const link = buildDeepLink(def, placeholders);
        assert.deepEqual(
          findPrivateData({
            title: rendered.title,
            body: rendered.body,
            deepLink: typeof link === "string" ? link : "",
          }),
          [],
        );
      },
    ),
  );
});
