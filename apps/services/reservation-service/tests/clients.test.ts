import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import {
  AppError,
  JwtServiceIdentityVerifier,
  ServiceIdentitySigner,
} from "@pantryloop/backend-common";
import {
  HttpDonationServiceClient,
  StubDonationServiceClient,
  type ReservabilitySnapshot,
} from "../src/modules/reservation/infrastructure/clients/donation-service-client.ts";
import {
  HttpMatchingServiceClient,
  StubMatchingServiceClient,
} from "../src/modules/reservation/infrastructure/clients/matching-service-client.ts";
import {
  HttpOrganizationServiceClient,
  StubOrganizationServiceClient,
  type EligibilitySnapshot,
} from "../src/modules/reservation/infrastructure/clients/organization-service-client.ts";

const DONATION_ID = "11111111-1111-4111-8111-111111111111";
const ORG_ID = "22222222-2222-4222-8222-222222222222";
const USER_ID = "33333333-3333-4333-8333-333333333333";
const SECRET_BODY = "SECRET-UPSTREAM-BODY 12 Private Street";

const { privateKey, publicKey } = generateKeyPairSync("ec", {
  namedCurve: "P-256",
});
const signer = new ServiceIdentitySigner({
  privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
});
const verifier = new JwtServiceIdentityVerifier({
  publicKeys: {
    "reservation-service": publicKey
      .export({ type: "spki", format: "pem" })
      .toString(),
  },
});

const reservability: ReservabilitySnapshot = {
  donationId: DONATION_ID,
  donorOrganizationId: "44444444-4444-4444-8444-444444444444",
  status: "PUBLISHED",
  collectionDeadline: "2030-01-01T10:00:00.000Z",
  quantity: 12,
  unit: "kg",
  aggregateVersion: 3,
};
const wireOrg = {
  organizationId: ORG_ID,
  organizationType: "NGO",
  status: "VERIFIED",
  aggregateVersion: 5,
  callerMembership: { role: "NGO_ADMIN", status: "ACTIVE" },
  capabilityVersion: 2,
  serviceAreas: [],
};

interface Seen {
  method: string;
  url: string;
  headers: IncomingMessage["headers"];
  body: string;
}
type Handler = (seen: Seen) => {
  status: number;
  body: string;
  delayMs?: number;
};

let server: Server;
let baseUrl: string;
let handler: Handler;
const requests: Seen[] = [];

before(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const seen: Seen = {
        method: req.method ?? "",
        url: req.url ?? "",
        headers: req.headers,
        body: Buffer.concat(chunks).toString(),
      };
      requests.push(seen);
      const reply = handler(seen);
      setTimeout(() => {
        res.writeHead(reply.status, { "content-type": "application/json" });
        res.end(reply.body);
      }, reply.delayMs ?? 0);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => {
  server.closeAllConnections();
  server.close();
});

const bearer = (seen: Seen): string =>
  (seen.headers["authorization"] ?? "").replace(/^Bearer /, "");

async function rejection(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof AppError);
    return error;
  }
  assert.fail("expected a rejection");
}

function assertUnavailable(error: AppError, dependency: string): void {
  assert.equal(error.status, 503);
  assert.equal(error.code, "UPSTREAM_UNAVAILABLE");
  assert.deepEqual(error.details, { dependency });
  assert.ok(!JSON.stringify([error.message, error.details]).includes("SECRET"));
  assert.ok(!error.message.includes("127.0.0.1"));
}

const donationClient = (extra: { timeoutMs?: number } = {}) =>
  new HttpDonationServiceClient({
    baseUrl,
    signer,
    audience: "donation-service",
    ...extra,
  });

test("donation client signs its own scoped token and returns the snapshot", async () => {
  handler = () => ({ status: 200, body: JSON.stringify(reservability) });
  requests.length = 0;
  const result = await donationClient().getReservabilitySnapshot(DONATION_ID, {
    correlationId: "cid-9",
  });
  assert.deepEqual(result, reservability);
  const seen = requests[0];
  assert.ok(seen);
  assert.equal(seen.method, "GET");
  assert.equal(seen.url, `/internal/v1/donations/${DONATION_ID}/reservability`);
  assert.equal(seen.headers["x-correlation-id"], "cid-9");
  const identity = await verifier.verify(bearer(seen), {
    audience: "donation-service",
    scopes: ["donation:read-reservability"],
  });
  assert.equal(identity.caller, "reservation-service");
  await assert.rejects(
    verifier.verify(bearer(seen), { audience: "matching-service" }),
  );
});

test("donation client maps 404 to NOT_FOUND", async () => {
  handler = () => ({ status: 404, body: "{}" });
  const error = await rejection(
    donationClient().getReservabilitySnapshot(DONATION_ID),
  );
  assert.equal(error.status, 404);
  assert.equal(error.code, "NOT_FOUND");
});

test("donation client hides a 500 body and a malformed body behind UPSTREAM_UNAVAILABLE", async () => {
  handler = () => ({ status: 500, body: SECRET_BODY });
  assertUnavailable(
    await rejection(donationClient().getReservabilitySnapshot(DONATION_ID)),
    "donation",
  );
  handler = () => ({ status: 200, body: JSON.stringify({ donationId: "x" }) });
  assertUnavailable(
    await rejection(donationClient().getReservabilitySnapshot(DONATION_ID)),
    "donation",
  );
  handler = () => ({
    status: 200,
    body: JSON.stringify({ ...reservability, donationId: "other" }),
  });
  assertUnavailable(
    await rejection(donationClient().getReservabilitySnapshot(DONATION_ID)),
    "donation",
  );
});

test("donation client times out with UPSTREAM_UNAVAILABLE", async () => {
  handler = () => ({
    status: 200,
    body: JSON.stringify(reservability),
    delayMs: 500,
  });
  assertUnavailable(
    await rejection(
      donationClient({ timeoutMs: 50 }).getReservabilitySnapshot(DONATION_ID),
    ),
    "donation",
  );
});

test("unreachable dependency and signing failure give UPSTREAM_UNAVAILABLE", async () => {
  const down = new HttpDonationServiceClient({
    baseUrl: "http://127.0.0.1:1",
    signer,
    audience: "donation-service",
    timeoutMs: 500,
  });
  assertUnavailable(
    await rejection(down.getReservabilitySnapshot(DONATION_ID)),
    "donation",
  );
  const broken = new HttpDonationServiceClient({
    baseUrl,
    signer: { sign: () => Promise.reject(new Error("key SECRET")) },
    audience: "donation-service",
  });
  assertUnavailable(
    await rejection(broken.getReservabilitySnapshot(DONATION_ID)),
    "donation",
  );
});

test("organization client calls PL-003's route and maps its shape", async () => {
  handler = () => ({ status: 200, body: JSON.stringify(wireOrg) });
  requests.length = 0;
  const client = new HttpOrganizationServiceClient({
    baseUrl,
    signer,
    audience: "organization-service",
  });
  const result = await client.getEligibilitySnapshot(ORG_ID, USER_ID);
  assert.equal(result.verificationStatus, "VERIFIED");
  assert.deepEqual(result.callerMembership, {
    active: true,
    role: "NGO_ADMIN",
  });
  const seen = requests[0];
  assert.ok(seen);
  assert.equal(
    seen.url,
    `/internal/v1/organizations/${ORG_ID}/eligibility-snapshot?userId=${USER_ID}`,
  );
  await verifier.verify(bearer(seen), {
    audience: "organization-service",
    scopes: ["organization:read-snapshot"],
  });

  const { callerMembership: _omit, ...noMember } = wireOrg;
  handler = () => ({ status: 200, body: JSON.stringify(noMember) });
  const none = await client.getEligibilitySnapshot(ORG_ID, USER_ID);
  assert.equal(none.callerMembership, null);

  handler = () => ({ status: 503, body: SECRET_BODY });
  assertUnavailable(
    await rejection(client.getEligibilitySnapshot(ORG_ID, USER_ID)),
    "organization",
  );
});

const eligibility: EligibilitySnapshot = {
  organizationId: ORG_ID,
  organizationType: "NGO",
  verificationStatus: "VERIFIED",
  callerMembership: { active: true, role: "NGO_ADMIN" },
  capabilityVersion: 2,
  serviceAreas: [],
  aggregateVersion: 5,
};

test("matching client posts both snapshots and validates the evaluation", async () => {
  const client = new HttpMatchingServiceClient({
    baseUrl,
    signer,
    audience: "matching-service",
  });
  handler = () => ({
    status: 200,
    body: JSON.stringify({
      eligible: false,
      policyVersion: "v7",
      failedCheck: "SERVICE_AREA",
    }),
  });
  requests.length = 0;
  const result = await client.evaluateEligibility(reservability, eligibility);
  assert.deepEqual(result, {
    eligible: false,
    policyVersion: "v7",
    failedCheck: "SERVICE_AREA",
  });
  const seen = requests[0];
  assert.ok(seen);
  assert.equal(seen.method, "POST");
  assert.equal(seen.url, "/internal/v1/eligibility/evaluate");
  assert.deepEqual(JSON.parse(seen.body), { reservability, eligibility });
  await verifier.verify(bearer(seen), {
    audience: "matching-service",
    scopes: ["matching:evaluate"],
  });

  // An ineligible answer without a failed check is a broken contract and fails closed.
  handler = () => ({
    status: 200,
    body: JSON.stringify({ eligible: false, policyVersion: "v7" }),
  });
  assertUnavailable(
    await rejection(client.evaluateEligibility(reservability, eligibility)),
    "matching",
  );
  // A 404 from Matching is not a missing subject: it fails closed too.
  handler = () => ({ status: 400, body: SECRET_BODY });
  assertUnavailable(
    await rejection(client.evaluateEligibility(reservability, eligibility)),
    "matching",
  );
});

test("stub clients are deterministic and can simulate outages", async () => {
  const donation = new StubDonationServiceClient([reservability]);
  assert.deepEqual(
    await donation.getReservabilitySnapshot(DONATION_ID),
    reservability,
  );
  assert.equal(
    (await rejection(donation.getReservabilitySnapshot("nope"))).code,
    "NOT_FOUND",
  );
  donation.setUnavailable(true);
  assertUnavailable(
    await rejection(donation.getReservabilitySnapshot(DONATION_ID)),
    "donation",
  );

  const org = new StubOrganizationServiceClient([eligibility]);
  assert.deepEqual(
    await org.getEligibilitySnapshot(ORG_ID, USER_ID),
    eligibility,
  );
  org.setUnavailable(true);
  assertUnavailable(
    await rejection(org.getEligibilitySnapshot(ORG_ID, USER_ID)),
    "organization",
  );

  const matching = new StubMatchingServiceClient();
  assert.equal(
    (await matching.evaluateEligibility(reservability, eligibility)).eligible,
    true,
  );
  matching.failFor(ORG_ID, "HANDLING_STORAGE");
  const failed = await matching.evaluateEligibility(reservability, eligibility);
  assert.equal(failed.failedCheck, "HANDLING_STORAGE");
  matching.setUnavailable(true);
  assertUnavailable(
    await rejection(matching.evaluateEligibility(reservability, eligibility)),
    "matching",
  );
});
