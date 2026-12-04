import { runInInjectionContext } from "@angular/core";
import { createApplication } from "@angular/platform-browser";
import { ApiClient, API_CLIENT, type PreparedRequest } from "@pantryloop/frontend/core/api";
import { AUTH_ADAPTER, SessionScope } from "@pantryloop/frontend/core/auth";
import { createFakeAuthAdapter } from "@pantryloop/frontend/core/auth/testing";
import { afterEach, expect, test } from "vitest";
import { FulfillmentPage } from "./fulfillment-page.ts";

const ORG_ID = "11111111-1111-4111-8111-111111111111";
const FULFILLMENT_ID = "22222222-2222-4222-8222-222222222222";
const RESERVATION_ID = "33333333-3333-4333-8333-333333333333";
const COLLECTOR_ID = "44444444-4444-4444-8444-444444444444";
const fulfillment = {
  id: FULFILLMENT_ID,
  reservationId: RESERVATION_ID,
  donationId: "55555555-5555-4555-8555-555555555555",
  ngoOrganizationId: ORG_ID,
  donorOrganizationId: "66666666-6666-4666-8666-666666666666",
  fulfillmentMode: "NGO_SELF_PICKUP",
  status: "CREATED",
  isHeld: false,
  version: 1,
  collectorUserId: null,
  unitCode: "KG",
  reservedQuantity: "2",
  handedOverQuantity: null,
  partnerCollectedQuantity: null,
  deliveredQuantity: null,
  recipientReceivedQuantity: null,
  verifiedCompletedQuantity: null,
  createdAt: "2030-01-01T10:00:00Z",
  updatedAt: "2030-01-01T10:00:00Z",
  deliveryTask: null,
} as const;
const privatePickupDetails = {
  donationId: fulfillment.donationId,
  exactAddress: "Authorized private pickup address",
  exactLat: 51.5,
  exactLng: -0.12,
  pickupInstructions: "Use the side entrance.",
};
const cleanup: (() => void)[] = [];

afterEach(() => cleanup.splice(0).forEach((fn) => fn()));

async function harness() {
  const auth = createFakeAuthAdapter({
    restorable: {
      userId: "synthetic-ngo-user",
      activeOrganizationId: ORG_ID,
      memberships: [{
        organizationId: ORG_ID,
        organizationType: "NGO",
        organizationStatus: "VERIFIED",
        role: "NGO_ADMIN",
      }],
    },
  });
  await auth.restoreSession();
  const requests: PreparedRequest[] = [];
  let holdPickup: Promise<void> | undefined;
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
      if (request.path.endsWith("/pickup-details")) await holdPickup;
      return {
        status: 200,
        body: request.path.endsWith("/pickup-details")
          ? privatePickupDetails
          : request.method === "POST"
            ? { ...fulfillment, collectorUserId: COLLECTOR_ID }
            : { items: [fulfillment], nextCursor: null },
        headers: {},
        correlationId: "synthetic-fulfillment-correlation",
      };
    },
  });
  const app = await createApplication({
    providers: [
      { provide: AUTH_ADAPTER, useValue: auth },
      { provide: API_CLIENT, useValue: client },
    ],
  });
  cleanup.push(() => app.destroy());
  const page = runInInjectionContext(app.injector, () => new FulfillmentPage());
  return {
    page,
    requests,
    scope: app.injector.get(SessionScope),
    holdPickup: (promise: Promise<void>) => { holdPickup = promise; },
  };
}

test("loads fulfillment data without requesting private pickup details until explicitly requested", async () => {
  const { page, requests } = await harness();
  await page.load();
  expect(page.items()).toHaveLength(1);
  expect(requests.some((request) => request.path.endsWith("/pickup-details"))).toBe(false);

  await page.revealPickupLocation(fulfillment);
  expect(requests.some((request) => request.path === `/reservations/${RESERVATION_ID}/pickup-details`)).toBe(true);
  expect(page.privateLocation()?.exactAddress).toBe(privatePickupDetails.exactAddress);
  page.close();
  expect(page.privateLocation()).toBeNull();
});

test("collector designation uses the central API client and an idempotency key", async () => {
  const { page, requests } = await harness();
  await page.designateCollector(
    fulfillment,
    COLLECTOR_ID,
  );
  const request = requests.find((entry) => entry.path === `/fulfillments/${FULFILLMENT_ID}/collector`);
  expect(request?.body).toEqual({ collectorUserId: COLLECTOR_ID });
  expect(request?.headers["Idempotency-Key"]).toBeTruthy();
  expect(page.saved()).toBe(true);
});

test.each(["close", "session clear"] as const)(
  "does not reveal a late pickup response after %s",
  async (action) => {
    const h = await harness();
    let release!: () => void;
    h.holdPickup(new Promise<void>((resolve) => { release = resolve; }));
    const pending = h.page.revealPickupLocation(fulfillment);
    if (action === "close") h.page.close();
    else await h.scope.clearAll("sessionEnded");
    release();
    await pending;
    expect(h.page.privateLocation()).toBeNull();
  },
);
