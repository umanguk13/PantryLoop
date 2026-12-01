import assert from "node:assert/strict";
import { test } from "node:test";
import { seedRefusal } from "./seed-demo-platform-admin.mjs";

const LOCAL = "postgresql://organization_mig:pw@localhost:55433/pantryloop?schema=organization";
const ok = { PANTRYLOOP_ALLOW_DEMO_SEED: "1" };

test("allows an explicit local run", () => {
  assert.equal(seedRefusal(ok, LOCAL), null);
});

test("refuses in production under any environment variable name", () => {
  for (const name of ["NODE_ENV", "APP_ENV", "ENVIRONMENT"]) {
    for (const value of ["production", "PROD", " Production "]) {
      assert.match(seedRefusal({ ...ok, [name]: value }, LOCAL) ?? "", /refusing/);
    }
  }
});

test("refuses without the explicit opt-in, without a URL and for non-local hosts", () => {
  assert.match(seedRefusal({}, LOCAL) ?? "", /PANTRYLOOP_ALLOW_DEMO_SEED/);
  assert.match(seedRefusal(ok, undefined) ?? "", /not set/);
  assert.match(seedRefusal(ok, "postgresql://u:p@db.example.com:5432/x") ?? "", /not local/);
  assert.match(seedRefusal(ok, "not a url") ?? "", /not a valid URL/);
});
