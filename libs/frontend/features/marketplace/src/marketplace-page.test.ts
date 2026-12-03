import { createApplication } from "@angular/platform-browser";
import { runInInjectionContext } from "@angular/core";
import {
  API_CLIENT,
  ApiClient,
  type PreparedRequest,
} from "@pantryloop/frontend/core/api";
import { AUTH_ADAPTER } from "@pantryloop/frontend/core/auth";
import { createFakeAuthAdapter } from "@pantryloop/frontend/core/auth/testing";
import { afterEach, expect, test } from "vitest";
import { MarketplacePage } from "./marketplace-page.ts";

const ORG_ID = "11111111-1111-4111-8111-111111111111";
const DONATION_ID = "22222222-2222-4222-8222-222222222222";
const listing = {
  donationId: DONATION_ID,
  categoryCode: "BAKED_GOODS",
  quantity: 5,
  unit: "KG",
  collectionDeadline: "2030-01-01T10:00:00Z",
  pickupWindow: {
    from: "2030-01-01T08:00:00Z",
    to: "2030-01-01T10:00:00Z",
  },
  handlingStorageTags: ["KEEP_COOL"],
  approxLocation: { lat: 51.5, lng: -0.12 },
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
      const body = request.url.includes("/matches/for-ngo")
        ? {
            type: "RECOMMENDATION",
            isReservation: false,
            policyVersionId: ORG_ID,
            refreshLag: { maxMilliseconds: 12 },
            candidatesTruncated: false,
            nextCursor: null,
            items: [{ rank: 1, listing, score: { score: 90, policyVersionId: ORG_ID, explanation: [{ factor: "distance", contribution: 90, description: "Nearby" }] } }],
          }
        : request.url.endsWith(`/marketplace/${DONATION_ID}`)
          ? {
              listing,
              eligibility: { status: "ELIGIBLE", failedChecks: [], reasons: [] },
              score: { score: 90, policyVersionId: ORG_ID, explanation: [{ factor: "distance", contribution: 90, description: "Nearby" }] },
              policyVersionId: ORG_ID,
              donorAddress: "must never reach a view",
            }
          : { items: [listing], nextCursor: null };
      return {
        status: 200,
        body,
        headers: {},
        correlationId: "synthetic-marketplace-correlation",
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
  const page = runInInjectionContext(app.injector, () => new MarketplacePage());
  return { page, requests };
}

test("maps marketplace filters and renders only the public donation shape", async () => {
  const { page, requests } = await harness();
  page.categoryFilter.set("BAKED_GOODS");
  page.withinServiceAreas.set(true);
  await page.search();
  const request = requests.at(-1);
  if (request === undefined) throw new Error("Missing marketplace request");
  expect(new URL(request.url).searchParams.get("categoryCodes")).toBe("BAKED_GOODS");
  expect(new URL(request.url).searchParams.get("withinMyServiceAreas")).toBe("true");
  expect(page.items()).toEqual([listing]);
  await page.open(listing);
  expect(page.detail()?.listing.donationId).toBe(DONATION_ID);
  expect(page.detail()).not.toHaveProperty("donorAddress");
});

test("uses the recommendations contract and labels it as a non-reservation", async () => {
  const { page } = await harness();
  await page.loadRecommendations();
  expect(page.recommendations()?.isReservation).toBe(false);
  expect(page.recommendations()?.items[0]?.rank).toBe(1);
});
