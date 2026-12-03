import { runInInjectionContext } from "@angular/core";
import { createApplication } from "@angular/platform-browser";
import {
  API_CLIENT,
  ApiClient,
  type PreparedRequest,
} from "@pantryloop/frontend/core/api";
import { AUTH_ADAPTER } from "@pantryloop/frontend/core/auth";
import { createFakeAuthAdapter } from "@pantryloop/frontend/core/auth/testing";
import { afterEach, expect, test } from "vitest";
import { AiAssistancePage } from "./ai-assistance-page.ts";

const ORG_ID = "11111111-1111-4111-8111-111111111111";
const ANALYSIS_ID = "22222222-2222-4222-8222-222222222222";
const analysis = {
  analysis_id: ANALYSIS_ID,
  model_metadata: { provider: "synthetic", model: "test", model_version: "1" },
  usage_metadata: {
    input_units: 1,
    output_units: 1,
    estimated_cost: 0,
    cost_currency: "USD",
  },
  result: {
    name_suggestion: {
      name: "Vegetable soup",
      category_hint: "PREPARED_MEALS",
      confidence: 0.8,
      uncertainty: "low_confidence",
    },
    description_suggestion: {
      description: "A donor-described sample.",
      confidence: 0.7,
      uncertainty: "low_confidence",
      is_suggestion_only: true,
    },
    overall_confidence: 0.75,
    uncertainty: "low_confidence",
    provider: "synthetic",
    is_suggestion_only: true,
  },
};
const cleanup: (() => void)[] = [];

afterEach(() => cleanup.splice(0).forEach((fn) => fn()));

async function harness(providerUnavailable = false) {
  const auth = createFakeAuthAdapter({
    restorable: {
      userId: "synthetic-donor-user",
      activeOrganizationId: ORG_ID,
      memberships: [
        {
          organizationId: ORG_ID,
          organizationType: "DONOR",
          organizationStatus: "VERIFIED",
          role: "DONOR_ADMIN",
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
      return {
        status: request.path.endsWith("/confirmation") ? 201 : 200,
        body: request.path.endsWith("/confirmation")
          ? {
              analysis_id: ANALYSIS_ID,
              decision: "edited_then_accepted",
              edited_fields: ["description_suggestion"],
              confirmed_by_user_id: "synthetic-user",
              confirmed_at: "2030-01-01T10:00:00Z",
            }
          : providerUnavailable
            ? {
                ...analysis,
                result: {
                  name_suggestion: null,
                  description_suggestion: null,
                  overall_confidence: 0,
                  uncertainty: "provider_unavailable",
                  provider: "synthetic",
                  is_suggestion_only: true,
                },
              }
            : analysis,
        headers: {},
        correlationId: "synthetic-ai-correlation",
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
  const page = runInInjectionContext(app.injector, () => new AiAssistancePage());
  return { page, requests };
}

test("sends text only, validates suggestions, and records confirmation field names only", async () => {
  const { page, requests } = await harness();
  page.descriptionText.set("A donor-described sample meal.");
  await page.analyze();
  const analyze = requests.find((request) => request.path === "/ai/suggest-listing");
  expect(analyze?.body).toEqual({ description: "A donor-described sample meal." });
  expect(analyze?.headers["Idempotency-Key"]).toBeTruthy();
  expect(page.analysis()?.result).toMatchObject({ is_suggestion_only: true });

  page.editedDescription.set("Edited donor description.");
  await page.confirm("accepted");
  const confirmation = requests.find((request) => request.path.endsWith("/confirmation"));
  expect(confirmation?.body).toEqual({
    decision: "edited_then_accepted",
    edited_fields: ["description_suggestion"],
  });
  expect(confirmation?.body).not.toHaveProperty("description");
  expect(page.confirmationSaved()).toBe(true);
});

test("retains provider-unavailable uncertainty as a manual-fallback suggestion state", async () => {
  const { page } = await harness(true);
  page.descriptionText.set("A donor-described sample meal.");
  await page.analyze();
  expect(page.overallUncertainty()).toBe("provider_unavailable");
  expect(page.error()).toBeNull();
});
