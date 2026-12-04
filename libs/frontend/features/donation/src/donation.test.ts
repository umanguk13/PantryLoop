import { createApplication } from "@angular/platform-browser";
import {
  API_CLIENT,
  ApiClient,
  createSubmission,
  normalizeNonEnvelopeFailure,
  type PreparedRequest,
} from "@pantryloop/frontend/core/api";
import { AUTH_ADAPTER, SessionScope } from "@pantryloop/frontend/core/auth";
import { createFakeAuthAdapter } from "@pantryloop/frontend/core/auth/testing";
import { afterEach, expect, test, vi } from "vitest";
import {
  DonationApi,
  donationBody,
  donationFormSchema,
  emptyDonationForm,
  pickupSchema,
  unsupportedClears,
} from "./donation-api.ts";
import { DonationStore } from "./donation-store.ts";

// Synthetic fixtures only; no production API fallback.
const ID = "11111111-1111-4111-8111-111111111111";
const fixture = {
  id: ID,
  version: 1,
  foodName: "Synthetic meal",
  listingStatus: "DRAFT",
  availabilityStatus: "AVAILABLE",
  description: null,
  categoryCode: null,
  foodConditionCode: null,
  quantity: null,
  unitCode: null,
  allergenMode: null,
  allergenCodes: [],
  storageCodes: [],
  handlingCodes: [],
  preparedAt: null,
  useByAt: null,
  collectionWindowStartAt: null,
  collectionDeadlineAt: null,
  createdAt: "2030-01-01T00:00:00Z",
  updatedAt: "2030-01-01T00:00:00Z",
};
const cleanup: (() => void)[] = [];
afterEach(() => cleanup.splice(0).forEach((fn) => fn()));
async function harness() {
  const auth = createFakeAuthAdapter({
    restorable: {
      userId: "synthetic-user",
      activeOrganizationId: ID,
      memberships: [
        {
          organizationId: ID,
          organizationType: "DONOR",
          organizationStatus: "VERIFIED",
          role: "DONOR_ADMIN",
        },
      ],
    },
  });
  await auth.restoreSession();
  const requests: PreparedRequest[] = [];
  let override: ((r: PreparedRequest) => Promise<unknown>) | undefined;
  const client = new ApiClient({
    runtime: { apiBaseUrl: "https://synthetic.example.test" },
    platform: "web",
    context: { getActiveOrganizationId: () => ID, getLocale: () => "en" },
    tokens: auth,
    transport: async (request) => {
      requests.push(request);
      const body = override
        ? await override(request)
        : request.path === "/donations/reference-data"
          ? {
              catalogs: Object.fromEntries(
                [
                  "categories",
                  "units",
                  "foodConditions",
                  "allergens",
                  "storageCodes",
                  "handlingCodes",
                ].map((k) => [k, { configured: false }]),
              ),
            }
          : request.path === "/donations" && request.method === "GET"
            ? { items: [], nextCursor: null }
            : fixture;
      return {
        status: 200,
        body,
        headers: {},
        correlationId: "synthetic-donation-reference",
      };
    },
  });
  const app = await createApplication({
    providers: [
      { provide: AUTH_ADAPTER, useValue: auth },
      { provide: API_CLIENT, useValue: client },
      DonationApi,
      DonationStore,
    ],
  });
  cleanup.push(() => app.destroy());
  return {
    api: app.injector.get(DonationApi),
    store: () => app.injector.get(DonationStore),
    scope: app.injector.get(SessionScope),
    requests,
    setResponse: (fn: typeof override) => {
      override = fn;
    },
  };
}
test("saves a minimal draft without fabricating catalogs, quantity, dates or declarations", () => {
  const value = donationFormSchema.parse({
    ...emptyDonationForm,
    foodName: "  Synthetic meal  ",
  });
  expect(donationBody(value)).toEqual({ foodName: "Synthetic meal" });
});
test.each([
  { foodName: " " },
  { quantity: "-1", unitCode: "KG" },
  { quantity: "0.0001", unitCode: "KG" },
  { quantity: "1000000000", unitCode: "KG" },
  { quantity: "5" },
  { unitCode: "KG" },
  { preparedAt: "invalid date" },
  { description: "x".repeat(2001) },
])("rejects malformed or incomplete donation input: %j", (change) => {
  const result = donationFormSchema.safeParse({
    ...emptyDonationForm,
    foodName: "Synthetic meal",
    ...change,
  });
  expect(result.success).toBe(false);
  if (!result.success)
    expect(
      result.error.issues.every((issue) =>
        issue.message.startsWith("donation."),
      ),
    ).toBe(true);
});
test("maps declarations and offset dates without AI safety or private fields", () => {
  const value = donationFormSchema.parse({
    ...emptyDonationForm,
    foodName: "Synthetic meal",
    quantity: "5",
    unitCode: "KG",
    allergenMode: "LISTED",
    allergenCodes: " MILK, MILK, NUTS ",
    useByAt: "2030-01-01T12:00:00+05:30",
  });
  expect(donationBody(value)).toMatchObject({
    quantity: 5,
    unitCode: "KG",
    allergenCodes: ["MILK", "NUTS"],
    useByAt: "2030-01-01T06:30:00.000Z",
  });
});
test("requires explicit valid private coordinates rather than silently defaulting blanks to zero", () => {
  const base = {
    exactAddress: "Synthetic address",
    exactLat: "",
    exactLng: "",
    pickupInstructions: "",
    publicLabel: "",
    localityLabel: "",
  };
  expect(pickupSchema.safeParse(base).success).toBe(false);
  expect(
    pickupSchema.safeParse({ ...base, exactLat: "91", exactLng: "0" }).success,
  ).toBe(false);
  expect(
    pickupSchema.safeParse({ ...base, exactLat: "0", exactLng: "0" }).success,
  ).toBe(true);
});
test("identifies saved fields the edit contract cannot clear", async () => {
  const h = await harness();
  const current = {
    ...(await h.api.read(ID, new AbortController().signal)),
    categoryCode: "MEALS",
    quantity: 5,
    unitCode: "KG",
  };
  expect(unsupportedClears(emptyDonationForm, current)).toEqual([
    "categoryCode",
    "quantity",
    "unitCode",
  ]);
});
test("publishes with the selected aggregate version and an explicit donor declaration version", async () => {
  const h = await harness();
  const current = await h.api.read(ID, new AbortController().signal);
  await h.api.action(
    current,
    "publish",
    { declarationPolicyVersion: "synthetic-policy-v1" },
    createSubmission(),
    new AbortController().signal,
  );
  expect(h.requests.at(-1)).toMatchObject({
    method: "POST",
    path: `/donations/${ID}/publish`,
    body: {
      expectedVersion: 1,
      declarationPolicyVersion: "synthetic-policy-v1",
    },
    headers: { "X-Active-Organization-Id": ID },
  });
});
test("sends cleared description and declaration lists when editing a draft", async () => {
  const h = await harness();
  const current = {
    ...(await h.api.read(ID, new AbortController().signal)),
    description: "Old description",
    storageCodes: ["KEEP_COOL"],
    handlingCodes: ["FRAGILE"],
  };
  await h.api.save(
    { ...emptyDonationForm, foodName: "Synthetic meal" },
    current,
    createSubmission(),
    new AbortController().signal,
  );
  expect(h.requests.at(-1)?.body).toMatchObject({
    expectedVersion: 1,
    description: "",
    storageCodes: [],
    handlingCodes: [],
  });
});
test("sends the confirmed declaration policy for published edits only", async () => {
  const h = await harness();
  const current = await h.api.read(ID, new AbortController().signal);
  const value = { ...emptyDonationForm, foodName: "Updated meal" };
  await h.api.save(
    value,
    { ...current, listingStatus: "PUBLISHED" },
    createSubmission(),
    new AbortController().signal,
    "approved-policy",
  );
  expect(h.requests.at(-1)?.body).toMatchObject({
    expectedVersion: 1,
    declarationPolicyVersion: "approved-policy",
  });
  await h.api.save(
    value,
    current,
    createSubmission(),
    new AbortController().signal,
    "approved-policy",
  );
  expect(h.requests.at(-1)?.body).not.toHaveProperty("declarationPolicyVersion");
});
test("keeps malformed responses and API failures explicit with a support reference", async () => {
  const h = await harness();
  h.setResponse(async () => ({ items: [{ id: ID }], nextCursor: null }));
  await expect(
    h.api.list("", null, new AbortController().signal),
  ).rejects.toMatchObject({
    kind: "contract",
    correlationId: "synthetic-donation-reference",
  });
});
test("prevents duplicate draft saves and ignores replies after session clearing", async () => {
  const h = await harness(),
    store = h.store();
  await vi.waitFor(() => expect(store.loaded()).toBe(true));
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  h.setResponse(async (request) => {
    if (request.method === "POST") {
      await held;
      return fixture;
    }
    throw normalizeNonEnvelopeFailure({ kind: "network" });
  });
  const value = { ...emptyDonationForm, foodName: "Synthetic meal" };
  const saving = store.save(value);
  await store.save(value);
  await vi.waitFor(() =>
    expect(h.requests.filter((r) => r.method === "POST")).toHaveLength(1),
  );
  await h.scope.clearAll("sessionEnded");
  release();
  await saving;
  expect(store.selected()).toBeNull();
  expect(store.items()).toEqual([]);
  expect(store.error()).toBeNull();
  expect(store.saved()).toBe(false);
});
