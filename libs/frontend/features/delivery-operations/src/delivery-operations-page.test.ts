import { runInInjectionContext } from "@angular/core";
import { createApplication } from "@angular/platform-browser";
import { ApiClient, API_CLIENT, type PreparedRequest } from "@pantryloop/frontend/core/api";
import { AUTH_ADAPTER } from "@pantryloop/frontend/core/auth";
import { createFakeAuthAdapter } from "@pantryloop/frontend/core/auth/testing";
import { afterEach, expect, test } from "vitest";
import { DeliveryOperationsPage } from "./delivery-operations-page.ts";

const ORG_ID = "11111111-1111-4111-8111-111111111111";
const TASK_ID = "22222222-2222-4222-8222-222222222222";
const privateRouteDetails = {
  organizationId: ORG_ID,
  exactAddress: "Authorized private delivery address",
  exactLat: 51.5,
  exactLng: -0.12,
};
const task = {
  id: TASK_ID,
  fulfillmentId: "33333333-3333-4333-8333-333333333333",
  donationId: "44444444-4444-4444-8444-444444444444",
  status: "TASK_OPEN",
  isHeld: false,
  reservedQuantity: "2",
  unitCode: "KG",
  claimedByOrgId: null,
  foodSummary: "Donor-provided summary",
  pickupLocality: "Approximate locality",
  collectionDeadline: "2030-01-01T12:00:00Z",
  assignments: [],
  createdAt: "2030-01-01T10:00:00Z",
};
const cleanup: (() => void)[] = [];

afterEach(() => cleanup.splice(0).forEach((fn) => fn()));

async function harness() {
  const auth = createFakeAuthAdapter({
    restorable: {
      userId: "synthetic-delivery-user",
      activeOrganizationId: ORG_ID,
      memberships: [{
        organizationId: ORG_ID,
        organizationType: "DELIVERY_PARTNER",
        organizationStatus: "VERIFIED",
        role: "DELIVERY_OPERATOR",
      }],
    },
  });
  await auth.restoreSession();
  const requests: PreparedRequest[] = [];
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
      return {
        status: 200,
        body: request.path.endsWith("/route-details")
          ? privateRouteDetails
          : request.method === "POST"
            ? { id: TASK_ID }
            : { items: [task], nextCursor: null },
        headers: {},
        correlationId: "synthetic-delivery-correlation",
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
  const page = runInInjectionContext(app.injector, () => new DeliveryOperationsPage());
  return { page, requests };
}

test("lists approximate task data without requesting private route details", async () => {
  const { page, requests } = await harness();
  await page.load();
  expect(page.items()).toHaveLength(1);
  expect(page.items()[0]?.pickupLocality).toBe("Approximate locality");
  expect(requests.some((request) => request.path.endsWith("/route-details"))).toBe(false);

  await page.revealRoute(task);
  expect(requests.some((request) => request.path === `/delivery-tasks/${TASK_ID}/route-details`)).toBe(true);
  expect(page.privateLocation()?.exactAddress).toBe(privateRouteDetails.exactAddress);
  page.close();
  expect(page.privateLocation()).toBeNull();
});

test("operator acceptance uses the central API client with an idempotency key", async () => {
  const { page, requests } = await harness();
  await page.accept(task);
  const request = requests.find((entry) => entry.path === `/delivery-tasks/${TASK_ID}/accept`);
  expect(request?.body).toEqual({});
  expect(request?.headers["Idempotency-Key"]).toBeTruthy();
  expect(page.saved()).toBe(true);
});
