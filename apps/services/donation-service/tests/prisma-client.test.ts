import assert from "node:assert/strict";
import { test } from "node:test";
import {
  RuntimeConnectionError,
  parseRuntimeConnection,
} from "../src/modules/donation/infrastructure/prisma/client.ts";

const base = "postgresql://donation_rt:secret@localhost:5433/pantryloop";

test("accepts the runtime role and strips the Prisma schema parameter", () => {
  const parsed = parseRuntimeConnection(`${base}?schema=donation`);
  assert.equal(parsed.schema, "donation");
  assert.ok(!parsed.connectionString.includes("schema="));
  assert.ok(parsed.connectionString.includes("donation_rt"));
});

test("defaults the schema to donation", () => {
  assert.equal(parseRuntimeConnection(base).schema, "donation");
});

test("refuses the migration role and any other role", () => {
  for (const user of ["donation_mig", "postgres", "organization_rt"]) {
    assert.throws(
      () =>
        parseRuntimeConnection(
          `postgresql://${user}:x@h:5432/db?schema=donation`,
        ),
      RuntimeConnectionError,
    );
  }
});

test("refuses another schema and non-postgres URLs without echoing credentials", () => {
  assert.throws(
    () => parseRuntimeConnection(`${base}?schema=organization`),
    RuntimeConnectionError,
  );
  assert.throws(
    () => parseRuntimeConnection("mysql://donation_rt:x@h/db"),
    RuntimeConnectionError,
  );
  assert.throws(
    () => parseRuntimeConnection("not a url with secret"),
    (error: unknown) =>
      error instanceof RuntimeConnectionError &&
      !error.message.includes("secret"),
  );
});
