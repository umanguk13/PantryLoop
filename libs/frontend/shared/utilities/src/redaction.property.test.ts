import { test } from "vitest";
import { assertProperty, fc } from "@pantryloop/frontend-test-tools/property";
import { redact } from "./redaction.ts";

// Feature: pl-001-frontend-foundation, Property 4: Sensitive values never survive redaction
// **Validates: Requirements 29.6**

const alnum = (min: number, max: number) =>
  fc
    .array(
      fc.constantFrom(
        ..."abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789".split(
          "",
        ),
      ),
      { minLength: min, maxLength: max },
    )
    .map((chars) => chars.join(""));

const capitalisedWord = fc
  .tuple(
    fc.constantFrom(..."ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("")),
    fc.array(fc.constantFrom(..."abcdefghijklmnopqrstuvwxyz".split("")), {
      minLength: 3,
      maxLength: 8,
    }),
  )
  .map(([head, tail]) => head + tail.join(""));

interface Sensitive {
  /** Full text placed in the payload. */
  text: string;
  /** Substring that must not survive redaction. */
  secret: string;
}

const bearer: fc.Arbitrary<Sensitive> = alnum(8, 30).map((token) => ({
  text: `Bearer ${token}`,
  secret: token,
}));

const email: fc.Arbitrary<Sensitive> = fc
  .tuple(alnum(1, 10), fc.stringMatching(/^[a-z]{2,8}$/))
  .map(([local, domain]) => {
    const address = `${local.toLowerCase()}@${domain}.com`;
    return { text: address, secret: address };
  });

const phone: fc.Arbitrary<Sensitive> = fc
  .stringMatching(/^[6-9][0-9]{9}$/)
  .map((digits) => {
    const number = `+91 ${digits}`;
    return { text: number, secret: number };
  });

const address: fc.Arbitrary<Sensitive> = fc
  .tuple(
    fc.integer({ min: 1, max: 9999 }),
    fc.array(capitalisedWord, { minLength: 0, maxLength: 2 }),
    fc.constantFrom(
      "Road",
      "Street",
      "Lane",
      "Marg",
      "Colony",
      "Nagar",
      "Society",
    ),
  )
  .map(([no, words, suffix]) => {
    const text = [String(no), ...words, suffix].join(" ");
    return { text, secret: text };
  });

const sensitive = fc.oneof(bearer, email, phone, address);

/** Embed the value alone or inside a short run of safe words. */
const sensitiveText = fc.tuple(sensitive, fc.boolean()).map(([s, embed]) => ({
  ...s,
  text: embed ? `see ${s.text} please` : s.text,
}));

const safeValue = fc.oneof(
  fc.stringMatching(/^[a-z]{0,12}$/),
  fc.integer({ min: -1000, max: 1000 }),
  fc.boolean(),
  fc.constant(null),
);

test("redaction removes every sensitive substring and preserves safe fields", () => {
  assertProperty(
    fc.property(
      fc.array(safeValue, { minLength: 0, maxLength: 6 }),
      fc.array(sensitiveText, { minLength: 1, maxLength: 5 }),
      fc.boolean(),
      (safeValues, sensitives, nested) => {
        const payload: Record<string, unknown> = {};
        safeValues.forEach((v, i) => {
          payload[`safe${i}`] = v;
        });
        const sensitiveFields: Record<string, unknown> = {};
        sensitives.forEach((s, i) => {
          sensitiveFields[`note${i}`] = s.text;
        });
        if (nested) {
          payload["detail"] = {
            list: Object.values(sensitiveFields),
            inner: sensitiveFields,
          };
        } else {
          Object.assign(payload, sensitiveFields);
        }

        const out = redact(payload) as Record<string, unknown>;
        const serialised = JSON.stringify(out);

        for (const s of sensitives) {
          if (serialised.includes(s.secret)) return false;
        }
        return safeValues.every((v, i) => out[`safe${i}`] === v);
      },
    ),
  );
});
