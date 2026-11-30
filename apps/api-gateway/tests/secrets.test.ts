import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import test from "node:test";
import { loadConfig, loadConfigOrExit } from "@pantryloop/backend-common";
import { serviceConfigSchema } from "../src/config/config.ts";
import { assertSecretsOrExit, validateSecrets } from "../src/config/secrets.ts";

const pair = (type: "ec" | "rsa" = "ec") => {
  const { privateKey, publicKey } =
    type === "ec"
      ? generateKeyPairSync("ec", { namedCurve: "P-256" })
      : generateKeyPairSync("rsa", { modulusLength: 2048 });
  return {
    privateKey: privateKey.export({ type: "pkcs8", format: "pem" }) as string,
    publicKey: publicKey.export({ type: "spki", format: "pem" }) as string,
  };
};

const base = { NODE_ENV: "test", SERVICE_NAME: "api-gateway", PORT: "3000" };
const cfg = (env: Record<string, string>) =>
  loadConfig(serviceConfigSchema, { ...base, ...env });

const prodEnv = {
  NODE_ENV: "production",
  SUPABASE_URL: "https://p.supabase.co",
  SUPABASE_ANON_KEY: "anon-secret-value",
  SUPABASE_JWKS_URL: "https://p.supabase.co/auth/v1/.well-known/jwks.json",
  SUPABASE_JWT_ISSUER: "https://p.supabase.co/auth/v1",
  SUPABASE_JWT_AUDIENCE: "authenticated",
  JWT_ALGORITHMS_ALLOWED: "ES256",
  JWKS_CACHE_TTL_SECONDS: "300",
};

/** Runs assertSecretsOrExit and captures the output and exit code. */
function run(config: ReturnType<typeof cfg>) {
  const lines: string[] = [];
  let code: number | undefined;
  const exit = ((c: number) => {
    code = c;
  }) as (c: number) => never;
  assertSecretsOrExit(config, { write: (l) => lines.push(l), exit });
  return { lines, code };
}

test("valid ES256 keys pass and nothing is written", () => {
  const k = pair();
  const config = cfg({
    SERVICE_IDENTITY_PRIVATE_KEY: k.privateKey,
    SERVICE_IDENTITY_PUBLIC_KEYS: JSON.stringify({
      "api-gateway": [{ kid: "k1", publicKey: k.publicKey }],
      legacy: k.publicKey,
    }),
  });
  assert.deepEqual(validateSecrets(config), []);
  assert.deepEqual(run(config), { lines: [], code: undefined });
});

test("unset keys pass outside production", () => {
  assert.deepEqual(validateSecrets(cfg({})), []);
});

test("garbage private key exits 1 naming the variable, never the value", () => {
  const secret = "super-secret-garbage-private-key-value";
  const { lines, code } = run(cfg({ SERVICE_IDENTITY_PRIVATE_KEY: secret }));
  assert.equal(code, 1);
  const output = lines.join("\n");
  assert.match(output, /SERVICE_IDENTITY_PRIVATE_KEY: unparsable/);
  assert.ok(!output.includes(secret));
});

test("a valid PEM that is not EC P-256 is rejected as wrong_algorithm", () => {
  const rsa = pair("rsa");
  const result = validateSecrets(
    cfg({
      SERVICE_IDENTITY_PRIVATE_KEY: rsa.privateKey,
      SERVICE_IDENTITY_PUBLIC_KEYS: JSON.stringify({ svc: rsa.publicKey }),
    }),
  );
  assert.deepEqual(result, [
    { variable: "SERVICE_IDENTITY_PRIVATE_KEY", reason: "wrong_algorithm" },
    { variable: "SERVICE_IDENTITY_PUBLIC_KEYS", reason: "wrong_algorithm" },
  ]);
});

test("an unparsable public key in a rotation list is reported without its value", () => {
  const good = pair();
  const secret = "not-a-pem-public-key-secret";
  const { lines, code } = run(
    cfg({
      SERVICE_IDENTITY_PUBLIC_KEYS: JSON.stringify({
        svc: [
          { kid: "a", publicKey: good.publicKey },
          { kid: "b", publicKey: secret },
        ],
      }),
    }),
  );
  assert.equal(code, 1);
  const output = lines.join("\n");
  assert.match(output, /SERVICE_IDENTITY_PUBLIC_KEYS: unparsable/);
  assert.ok(!output.includes(secret));
  assert.ok(!output.includes("BEGIN"));
});

test("production requires Supabase config and the private key", () => {
  const missing = validateSecrets(cfg({ NODE_ENV: "production" }));
  assert.deepEqual(
    missing.map((f) => f.variable).sort(),
    [
      "JWKS_CACHE_TTL_SECONDS",
      "JWT_ALGORITHMS_ALLOWED",
      "SERVICE_IDENTITY_PRIVATE_KEY",
      "SUPABASE_ANON_KEY",
      "SUPABASE_JWKS_URL",
      "SUPABASE_JWT_AUDIENCE",
      "SUPABASE_JWT_ISSUER",
      "SUPABASE_URL",
    ].sort(),
  );
  assert.ok(missing.every((f) => f.reason === "missing"));

  const k = pair();
  assert.deepEqual(
    validateSecrets(
      cfg({ ...prodEnv, SERVICE_IDENTITY_PRIVATE_KEY: k.privateKey }),
    ),
    [],
  );
  const { lines, code } = run(cfg(prodEnv));
  assert.equal(code, 1);
  assert.ok(!lines.join("\n").includes("anon-secret-value"));
});

test("the config logger never echoes a malformed public key map value", () => {
  const secret = "leaky-secret-json-value";
  const lines: string[] = [];
  let code: number | undefined;
  const exit = ((c: number) => {
    code = c;
  }) as (c: number) => never;
  loadConfigOrExit(serviceConfigSchema, {
    env: { ...base, SERVICE_IDENTITY_PUBLIC_KEYS: secret },
    write: (l) => lines.push(l),
    exit,
  });
  assert.equal(code, 1);
  const output = lines.join("\n");
  assert.match(output, /SERVICE_IDENTITY_PUBLIC_KEYS/);
  assert.ok(!output.includes(secret));
});
