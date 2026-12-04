import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { AppError } from "@pantryloop/backend-common";
import { StubOrganizationServiceClient } from "../src/clients/organization-service-client.ts";
import type {
  Membership,
  MembershipSnapshot,
} from "../src/clients/organization-service-client.ts";
import {
  ACTIVE_ORGANIZATION_HEADER,
  OrganizationContextResolver,
} from "../src/authorization/organization-context.ts";

const ngo: Membership = {
  organizationId: "org-ngo",
  organizationType: "NGO",
  role: "NGO_ADMIN",
  organizationStatus: "VERIFIED",
};
const donor: Membership = {
  organizationId: "org-donor",
  organizationType: "DONOR",
  role: "DONOR_STAFF",
  organizationStatus: "VERIFIED",
};

const snap = (...memberships: Membership[]): MembershipSnapshot => ({
  accountStatus: "ACTIVE",
  platformRoles: [],
  memberships,
});

const setup = (ttl = 30) => {
  const client = new StubOrganizationServiceClient();
  let t = 1_000_000;
  const resolver = new OrganizationContextResolver({
    client,
    cacheTtlSeconds: ttl,
    now: () => t,
  });
  return {
    client,
    resolver,
    advance: (ms: number) => {
      t += ms;
    },
  };
};

const isForbidden = (e: unknown): boolean =>
  e instanceof AppError && e.status === 403 && e.code === "FORBIDDEN";

describe("header constant", () => {
  test("is X-Active-Organization-Id", () => {
    assert.equal(ACTIVE_ORGANIZATION_HEADER, "X-Active-Organization-Id");
  });
});

describe("active-organization resolution", () => {
  test("header matching a membership selects it and derives its roles", async () => {
    const { client, resolver } = setup();
    client.setSnapshot("u", snap(ngo, donor));
    const ctx = await resolver.resolve("u", "org-donor");
    assert.equal(ctx.activeOrganizationId, "org-donor");
    assert.deepEqual(ctx.roles, ["DONOR_STAFF"]);
    assert.equal(ctx.memberships.length, 2);
  });

  test("header naming a foreign organization is FORBIDDEN", async () => {
    const { client, resolver } = setup();
    client.setSnapshot("u", snap(ngo));
    await assert.rejects(resolver.resolve("u", "org-other"), isForbidden);
  });

  test("empty header value and array header are FORBIDDEN", async () => {
    const { client, resolver } = setup();
    client.setSnapshot("u", snap(ngo));
    await assert.rejects(resolver.resolve("u", ""), isForbidden);
    await assert.rejects(resolver.resolve("u", ["org-ngo"]), isForbidden);
  });

  test("header with zero memberships is FORBIDDEN", async () => {
    const { resolver } = setup();
    await assert.rejects(resolver.resolve("u", "org-ngo"), isForbidden);
  });

  test("absent header with one membership is implicit", async () => {
    const { client, resolver } = setup();
    client.setSnapshot("u", snap(ngo));
    const ctx = await resolver.resolve("u", undefined);
    assert.equal(ctx.activeOrganizationId, "org-ngo");
    assert.deepEqual(ctx.roles, ["NGO_ADMIN"]);
  });

  test("absent header with multiple memberships leaves active undefined", async () => {
    const { client, resolver } = setup();
    client.setSnapshot("u", snap(ngo, donor));
    const ctx = await resolver.resolve("u", undefined);
    assert.equal(ctx.activeOrganizationId, undefined);
    assert.deepEqual(ctx.roles, []);
  });

  test("absent header with no memberships leaves active undefined", async () => {
    const { resolver } = setup();
    const ctx = await resolver.resolve("u", undefined);
    assert.equal(ctx.activeOrganizationId, undefined);
    assert.deepEqual(ctx.memberships, []);
  });

  test("disabled account is reported", async () => {
    const { client, resolver } = setup();
    client.setDisabled("u");
    const ctx = await resolver.resolve("u", undefined);
    assert.equal(ctx.accountStatus, "DISABLED");
  });
});

describe("snapshot cache", () => {
  test("serves from cache within TTL and refetches after expiry", async () => {
    const { client, resolver, advance } = setup(30);
    client.setSnapshot("u", snap(ngo));
    await resolver.resolve("u", undefined);
    advance(29_000);
    await resolver.resolve("u", undefined);
    assert.equal(client.calls, 1);
    advance(1_000);
    await resolver.resolve("u", undefined);
    assert.equal(client.calls, 2);
  });

  test("is keyed by userId", async () => {
    const { client, resolver } = setup();
    client.setSnapshot("a", snap(ngo)).setSnapshot("b", snap(donor));
    assert.equal(
      (await resolver.resolve("a", undefined)).activeOrganizationId,
      "org-ngo",
    );
    assert.equal(
      (await resolver.resolve("b", undefined)).activeOrganizationId,
      "org-donor",
    );
    assert.equal(client.calls, 2);
  });

  test("TTL 0 disables caching", async () => {
    const { client, resolver } = setup(0);
    await resolver.resolve("u", undefined);
    await resolver.resolve("u", undefined);
    assert.equal(client.calls, 2);
  });

  test("failures fail closed and are never cached", async () => {
    const { client, resolver } = setup();
    client.setSnapshot("u", snap(ngo)).failWithUnavailable();
    await assert.rejects(
      resolver.resolve("u", undefined),
      (e: unknown) =>
        e instanceof AppError && e.code === "UPSTREAM_UNAVAILABLE",
    );
    client.recover();
    const ctx = await resolver.resolve("u", undefined);
    assert.equal(ctx.activeOrganizationId, "org-ngo");
    assert.equal(client.calls, 2);
  });

  test("a stale cache entry is not used after failure on refresh", async () => {
    const { client, resolver, advance } = setup(30);
    client.setSnapshot("u", snap(ngo));
    await resolver.resolve("u", undefined);
    advance(31_000);
    client.failWithUnavailable();
    await assert.rejects(resolver.resolve("u", undefined));
  });

  test("invalidate forces a refetch", async () => {
    const { client, resolver } = setup();
    await resolver.resolve("u", undefined);
    resolver.invalidate("u");
    await resolver.resolve("u", undefined);
    assert.equal(client.calls, 2);
  });
});

describe("fresh read (R67, OD-15)", () => {
  test("default is the cached read, fresh: true skips the cache and refreshes it", async () => {
    const { client, resolver } = setup(30);
    client.setSnapshot("u1", snap(ngo));
    assert.equal(
      (await resolver.resolve("u1", undefined)).activeOrganizationId,
      "org-ngo",
    );
    client.setSnapshot("u1", snap(donor));
    // Default read still serves the cached snapshot.
    assert.equal(
      (await resolver.resolve("u1", undefined)).activeOrganizationId,
      "org-ngo",
    );
    // Fresh read sees the change and replaces the cached snapshot.
    assert.equal(
      (await resolver.resolve("u1", undefined, { fresh: true }))
        .activeOrganizationId,
      "org-donor",
    );
    assert.equal(
      (await resolver.resolve("u1", undefined)).activeOrganizationId,
      "org-donor",
    );
  });
});
