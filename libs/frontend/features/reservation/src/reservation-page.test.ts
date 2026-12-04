import { runInInjectionContext } from "@angular/core";
import { createApplication } from "@angular/platform-browser";
import { ActivatedRoute } from "@angular/router";
import {
  API_CLIENT,
  ApiClient,
  type PreparedRequest,
} from "@pantryloop/frontend/core/api";
import { AUTH_ADAPTER, SessionScope } from "@pantryloop/frontend/core/auth";
import { createFakeAuthAdapter } from "@pantryloop/frontend/core/auth/testing";
import { afterEach, expect, test } from "vitest";
import { ReservationPage } from "./reservation-page.ts";

const ORG_ID = "11111111-1111-4111-8111-111111111111";
const DONATION_ID = "22222222-2222-4222-8222-222222222222";
const RESERVATION_ID = "33333333-3333-4333-8333-333333333333";
const reservation = {
  id: RESERVATION_ID,
  donationId: DONATION_ID,
  donorOrganizationId: "44444444-4444-4444-8444-444444444444",
  ngoOrganizationId: ORG_ID,
  fulfillmentMode: "NGO_SELF_PICKUP",
  status: "RESERVED",
  collectionDeadline: "2030-01-01T10:00:00Z",
  version: 1,
  createdAt: "2030-01-01T08:00:00Z",
};
const cleanup: (() => void)[] = [];

afterEach(() => cleanup.splice(0).forEach((fn) => fn()));

async function harness() {
  const auth = createFakeAuthAdapter({
    restorable: {
      userId: "synthetic-ngo-user",
      activeOrganizationId: ORG_ID,
      memberships: [
        {
          organizationId: ORG_ID,
          organizationType: "NGO",
          organizationStatus: "VERIFIED",
          role: "NGO_ADMIN",
        },
      ],
    },
  });
  await auth.restoreSession();
  const requests: PreparedRequest[] = [];
  let holdPost: Promise<void> | undefined;
  const client = new ApiClient({
    runtime: { apiBaseUrl: "https://synthetic.example.test" },
    platform: "web",
    context: {
      getActiveOrganizationId: () => ORG_ID,
      getLocale: () => "en",
    },
    tokens: auth,
    transport: async (request) => {
      requests.push(request);
      if (request.method === "POST") await holdPost;
      return {
        status: request.method === "POST" ? 201 : 200,
        body: request.method === "POST" ? reservation : { items: [reservation], nextCursor: null },
        headers: {},
        correlationId: "synthetic-reservation-correlation",
      };
    },
  });
  const app = await createApplication({
    providers: [
      { provide: AUTH_ADAPTER, useValue: auth },
      { provide: API_CLIENT, useValue: client },
      {
        provide: ActivatedRoute,
        useValue: { snapshot: { queryParamMap: { get: () => null } } },
      },
    ],
  });
  cleanup.push(() => app.destroy());
  const page = runInInjectionContext(app.injector, () => new ReservationPage());
  return {
    page,
    requests,
    scope: app.injector.get(SessionScope),
    holdPost: (promise: Promise<void>) => { holdPost = promise; },
  };
}

test("reserves the whole donation for the active NGO with an idempotency key", async () => {
  const { page, requests } = await harness();
  page.requestedDonationId.set(DONATION_ID);
  page.beginReservation();
  await page.reserve();
  const create = requests.find((request) => request.method === "POST" && request.path === "/reservations");
  expect(create?.body).toEqual({
    donationId: DONATION_ID,
    organizationId: ORG_ID,
    fulfillmentMode: "NGO_SELF_PICKUP",
  });
  expect(create?.headers["Idempotency-Key"]).toBeTruthy();
  expect(page.saved()).toBe(true);
});

test("loads scoped reservation history without exposing private location fields", async () => {
  const { page, requests } = await harness();
  await page.load();
  const request = requests.at(-1);
  if (request === undefined) throw new Error("Missing reservation request");
  expect(new URL(request.url).searchParams.get("side")).toBe("NGO");
  expect(new URL(request.url).searchParams.get("organizationId")).toBe(ORG_ID);
  expect(page.items()).toEqual([reservation]);
  expect(page.items()[0]).not.toHaveProperty("pickupAddress");
});

test("prevents duplicate submissions and ignores a reply after session clearing", async () => {
  const h = await harness();
  let release!: () => void;
  h.holdPost(new Promise<void>((resolve) => { release = resolve; }));
  h.page.requestedDonationId.set(DONATION_ID);
  h.page.beginReservation();
  const pending = h.page.reserve();
  await h.page.reserve();
  expect(h.requests.filter((request) => request.method === "POST")).toHaveLength(1);
  await h.scope.clearAll("sessionEnded");
  release();
  await pending;
  expect(h.page.saved()).toBe(false);
  expect(h.page.error()).toBeNull();
  expect(h.page.items()).toEqual([]);
  expect(h.page.requestedDonationId()).toBe("");
});
