import assert from "node:assert/strict";
import { test } from "node:test";
import { parseRuntimeConnection } from "../src/modules/notification/infrastructure/prisma/client.ts";

test("runtime connections accept only the notification role and schema", () => {
  const parsed = parseRuntimeConnection(
    "postgresql://notification_rt:example@localhost:5432/example?schema=notification",
  );
  assert.equal(parsed.schema, "notification");
  assert.equal(
    new URL(parsed.connectionString).searchParams.has("schema"),
    false,
  );
  assert.throws(() =>
    parseRuntimeConnection("postgresql://notification_mig@localhost/example"),
  );
  assert.throws(() =>
    parseRuntimeConnection(
      "postgresql://notification_rt@localhost/example?schema=donation",
    ),
  );
});
