import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AppError,
  ConfigError,
  buildErrorEnvelope,
  loadConfig,
} from "@pantryloop/backend-common";
import {
  DEFAULT_DONATION_EVENT_BINDINGS,
  DEFAULT_ORGANIZATION_EVENT_BINDINGS,
  policyCatalogFromConfig,
  serviceConfigSchema,
} from "../src/config/config.ts";
import { requireGeoSearchMaxRadiusMeters } from "../src/modules/matching/infrastructure/policy/policy-catalog-port.ts";

const BASE = {
  SERVICE_NAME: "matching-service",
  PORT: "3003",
  NODE_ENV: "test",
};

test("starts with only the base variables and applies engineering defaults", () => {
  const config = loadConfig(serviceConfigSchema, BASE);
  assert.equal(config.MATCHING_LIST_DEFAULT_LIMIT, 20);
  assert.equal(config.MATCHING_LIST_MAX_LIMIT, 100);
  assert.equal(config.MATCHING_EVENTS_QUEUE, "matching.events");
  assert.equal(config.MATCHING_EVENTS_EXCHANGE, "pantryloop.events");
  assert.deepEqual(config.MATCHING_ORGANIZATION_EVENT_BINDINGS, [
    ...DEFAULT_ORGANIZATION_EVENT_BINDINGS,
  ]);
  assert.deepEqual(config.MATCHING_DONATION_EVENT_BINDINGS, [
    ...DEFAULT_DONATION_EVENT_BINDINGS,
  ]);
  assert.equal(config.SERVICE_IDENTITY_PUBLIC_KEYS, undefined);
});

test("empty variables count as unset", () => {
  const config = loadConfig(serviceConfigSchema, {
    ...BASE,
    MATCHING_LIST_DEFAULT_LIMIT: "",
    MATCHING_LIST_MAX_LIMIT: "",
    MATCHING_GEO_SEARCH_MAX_RADIUS_METERS: "",
    MATCHING_EVENTS_QUEUE: "",
    SERVICE_IDENTITY_PUBLIC_KEYS: "",
  });
  assert.equal(config.MATCHING_LIST_DEFAULT_LIMIT, 20);
  assert.equal(config.MATCHING_GEO_SEARCH_MAX_RADIUS_METERS, undefined);
  assert.equal(config.MATCHING_EVENTS_QUEUE, "matching.events");
});

test("geoSearchMaxRadiusMeters has no default: service starts, dependent query fails closed", () => {
  const config = loadConfig(serviceConfigSchema, BASE);
  const catalog = policyCatalogFromConfig(config);
  assert.equal(catalog.geoSearchMaxRadiusMeters, undefined);
  assert.throws(
    () => requireGeoSearchMaxRadiusMeters(catalog),
    (error: unknown) =>
      error instanceof AppError &&
      error.code === "POLICY_NOT_CONFIGURED" &&
      error.status === 503,
  );
});

test("the failing query carries the correlation id in its envelope", () => {
  const error = (() => {
    try {
      requireGeoSearchMaxRadiusMeters({});
    } catch (caught) {
      return caught as AppError;
    }
    throw new Error("expected a throw");
  })();
  const envelope = buildErrorEnvelope(
    error.code,
    error.message,
    "corr-42",
    error.details,
  );
  assert.equal(envelope.error.correlationId, "corr-42");
  assert.equal(envelope.error.code, "POLICY_NOT_CONFIGURED");
});

test("a configured radius ceiling is returned", () => {
  const config = loadConfig(serviceConfigSchema, {
    ...BASE,
    MATCHING_GEO_SEARCH_MAX_RADIUS_METERS: "12345", // test-only value, not a product default
  });
  assert.equal(
    requireGeoSearchMaxRadiusMeters(policyCatalogFromConfig(config)),
    12345,
  );
});

test("invalid technical values refuse start", () => {
  const invalid: ReadonlyArray<Record<string, string>> = [
    { MATCHING_LIST_DEFAULT_LIMIT: "0" },
    { MATCHING_LIST_DEFAULT_LIMIT: "abc" },
    { MATCHING_LIST_DEFAULT_LIMIT: "50", MATCHING_LIST_MAX_LIMIT: "10" },
    { MATCHING_GEO_SEARCH_MAX_RADIUS_METERS: "-5" },
    { MATCHING_GEO_SEARCH_MAX_RADIUS_METERS: "1.5" },
    { MATCHING_EVENTS_QUEUE: "bad name!" },
    { MATCHING_DONATION_EVENT_BINDINGS: " , " },
    { SERVICE_IDENTITY_PUBLIC_KEYS: "not json" },
    { SERVICE_IDENTITY_PUBLIC_KEYS: "{}" },
    { RABBITMQ_URL: "not a url" },
  ];
  for (const extra of invalid) {
    assert.throws(
      () => loadConfig(serviceConfigSchema, { ...BASE, ...extra }),
      ConfigError,
      JSON.stringify(Object.keys(extra)),
    );
  }
});

test("a ConfigError names variables, never the supplied value", () => {
  assert.throws(
    () =>
      loadConfig(serviceConfigSchema, {
        ...BASE,
        MATCHING_LIST_DEFAULT_LIMIT: "secret-value-xyz",
      }),
    (error: unknown) =>
      error instanceof ConfigError &&
      !error.message.includes("secret-value-xyz") &&
      error.message.includes("MATCHING_LIST_DEFAULT_LIMIT"),
  );
});

test("routing key lists and public keys are parsed", () => {
  const config = loadConfig(serviceConfigSchema, {
    ...BASE,
    MATCHING_DONATION_EVENT_BINDINGS: "EventA, EventB",
    SERVICE_IDENTITY_PUBLIC_KEYS: JSON.stringify({ "kid-1": "test-pem" }),
  });
  assert.deepEqual(config.MATCHING_DONATION_EVENT_BINDINGS, [
    "EventA",
    "EventB",
  ]);
  assert.deepEqual(config.SERVICE_IDENTITY_PUBLIC_KEYS, {
    "kid-1": "test-pem",
  });
});
