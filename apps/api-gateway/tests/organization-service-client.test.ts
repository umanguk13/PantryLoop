import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { after, afterEach, before, describe, test } from "node:test";
import { createLogger } from "@pantryloop/backend-common";
import {
  HttpOrganizationServiceClient,
  StubOrganizationServiceClient,
} from "../src/clients/organization-service-client.ts";
import type { MembershipSnapshot } from "../src/clients/organization-service-client.ts";

const SNAPSHOT: MembershipSnapshot = {
  accountStatus: "ACTIVE",
  platformRoles: [],
  memberships: [
    {
      organizationId: "org-1",
      organizationType: "NGO",
      role: "NGO_ADMIN",
      organizationStatus: "VERIFIED",
    },
  ],
};

describe("StubOrganizationServiceClient", () => {
  test("returns configured snapshots per user", async () => {
    const stub = new StubOrganizationServiceClient().setSnapshot(
      "u1",
      SNAPSHOT,
    );
    assert.deepEqual(await stub.getMembershipSnapshot("u1"), SNAPSHOT);
    assert.equal(stub.calls, 1);
  });

  test("supports a disabled account and zero memberships", async () => {
    const stub = new StubOrganizationServiceClient()
      .setDisabled("d")
      .setNoMemberships("n");
    assert.equal(
      (await stub.getMembershipSnapshot("d")).accountStatus,
      "DISABLED",
    );
    const none = await stub.getMembershipSnapshot("n");
    assert.equal(none.accountStatus, "ACTIVE");
    assert.deepEqual(none.memberships, []);
  });

  test("can simulate an outage and recover", async () => {
    const stub = new StubOrganizationServiceClient().failWithUnavailable();
    await assert.rejects(stub.getMembershipSnapshot("u"), {
      code: "UPSTREAM_UNAVAILABLE",
    });
    stub.recover();
    assert.equal((await stub.getMembershipSnapshot("u")).memberships.length, 0);
  });
});

describe("HttpOrganizationServiceClient", () => {
  let server: Server;
  let baseUrl = "";
  const noop = (): void => undefined;
  let handler: (req: IncomingMessage, res: ServerResponse) => void = noop;
  const seen: { url: string | undefined; auth: string | undefined }[] = [];

  before(async () => {
    server = createServer((req, res) => {
      seen.push({ url: req.url, auth: req.headers.authorization });
      handler(req, res);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(async () => {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  });
  afterEach(() => {
    seen.length = 0;
  });

  const client = (timeoutMs = 1000) =>
    new HttpOrganizationServiceClient({
      baseUrl,
      timeoutMs,
      logger: createLogger({ service: "test", level: "silent" }),
      serviceToken: () => Promise.resolve("service-token"),
    });

  const json = (res: ServerResponse, status: number, body: string): void => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(body);
  };

  test("returns a valid snapshot and calls the internal endpoint with the service token", async () => {
    handler = (_req, res) => json(res, 200, JSON.stringify(SNAPSHOT));
    assert.deepEqual(await client().getMembershipSnapshot("user/1"), SNAPSHOT);
    assert.equal(
      seen[0]?.url,
      "/internal/v1/users/user%2F1/membership-snapshot",
    );
    assert.equal(seen[0]?.auth, "Bearer service-token");
  });

  test("fails closed on timeout", async () => {
    handler = noop;
    await assert.rejects(client(50).getMembershipSnapshot("u"), {
      code: "UPSTREAM_UNAVAILABLE",
      status: 503,
    });
  });

  test("an absent platformRoles parses as an empty array and a present one is kept (R47)", async () => {
    handler = (_req, res) =>
      json(
        res,
        200,
        JSON.stringify({
          accountStatus: SNAPSHOT.accountStatus,
          memberships: SNAPSHOT.memberships,
        }),
      );
    assert.deepEqual(
      (await client().getMembershipSnapshot("u")).platformRoles,
      [],
    );
    handler = (_req, res) =>
      json(
        res,
        200,
        JSON.stringify({
          accountStatus: "ACTIVE",
          memberships: [],
          platformRoles: ["PLATFORM_ADMIN"],
        }),
      );
    assert.deepEqual(
      (await client().getMembershipSnapshot("u")).platformRoles,
      ["PLATFORM_ADMIN"],
    );
  });

  test("fails closed on an unknown platform role", async () => {
    handler = (_req, res) =>
      json(
        res,
        200,
        JSON.stringify({
          accountStatus: "ACTIVE",
          memberships: [],
          platformRoles: ["NGO_ADMIN"],
        }),
      );
    await assert.rejects(client().getMembershipSnapshot("u"), {
      code: "UPSTREAM_UNAVAILABLE",
    });
  });

  test("fails closed on 5xx and 4xx", async () => {
    for (const status of [500, 503, 404]) {
      handler = (_req, res) => json(res, status, "{}");
      await assert.rejects(client().getMembershipSnapshot("u"), {
        code: "UPSTREAM_UNAVAILABLE",
      });
    }
  });

  test("fails closed on malformed bodies", async () => {
    const bodies = [
      "not json",
      "{}",
      JSON.stringify({ accountStatus: "ACTIVE" }),
      JSON.stringify({ accountStatus: "UNKNOWN", memberships: [] }),
      JSON.stringify({
        accountStatus: "ACTIVE",
        platformRoles: [],
        memberships: [{ ...SNAPSHOT.memberships[0], role: "ROOT" }],
      }),
    ];
    for (const body of bodies) {
      handler = (_req, res) => json(res, 200, body);
      await assert.rejects(client().getMembershipSnapshot("u"), {
        code: "UPSTREAM_UNAVAILABLE",
      });
    }
  });

  test("fails closed when the service is unreachable or the token source fails", async () => {
    const unreachable = new HttpOrganizationServiceClient({
      baseUrl: "http://127.0.0.1:1",
      timeoutMs: 500,
      logger: createLogger({ service: "test", level: "silent" }),
      serviceToken: () => Promise.resolve("t"),
    });
    await assert.rejects(unreachable.getMembershipSnapshot("u"), {
      code: "UPSTREAM_UNAVAILABLE",
    });
    const noToken = new HttpOrganizationServiceClient({
      baseUrl,
      timeoutMs: 500,
      logger: createLogger({ service: "test", level: "silent" }),
      serviceToken: () => Promise.reject(new Error("no key")),
    });
    await assert.rejects(noToken.getMembershipSnapshot("u"), {
      code: "UPSTREAM_UNAVAILABLE",
    });
  });
});
