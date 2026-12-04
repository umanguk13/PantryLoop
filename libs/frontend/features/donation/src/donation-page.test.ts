import { signal } from "@angular/core";
import { getTestBed, TestBed } from "@angular/core/testing";
import {
  BrowserTestingModule,
  platformBrowserTesting,
} from "@angular/platform-browser/testing";
import { provideRouter } from "@angular/router";
import {
  I18N_CATALOG_FETCH,
  provideI18n,
} from "@pantryloop/frontend/core/i18n";
import { FORM_TRANSLATE, SubmitGuard } from "@pantryloop/frontend/shared/forms";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { DonationPage } from "./donation-page.ts";
import { DonationStore } from "./donation-store.ts";

beforeAll(() =>
  getTestBed().initTestEnvironment(
    BrowserTestingModule,
    platformBrowserTesting(),
  ),
);
afterEach(() => TestBed.resetTestingModule());

test("requires explicit declaration confirmation to edit a published donation", async () => {
  const selected = {
    id: "11111111-1111-4111-8111-111111111111",
    version: 1,
    foodName: "Synthetic meal",
    listingStatus: "PUBLISHED",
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
  };
  const store = {
    selected: signal(selected),
    references: signal(null),
    items: signal([]),
    images: signal([]),
    history: signal([]),
    historyCursor: signal(null),
    nextCursor: signal(null),
    filter: signal(""),
    loaded: signal(true),
    loading: signal(false),
    opening: signal(false),
    error: signal(null),
    saved: signal(false),
    guard: new SubmitGuard(),
    save: vi.fn().mockResolvedValue(undefined),
  };
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      ...provideI18n({ production: true }),
      {
        provide: I18N_CATALOG_FETCH,
        useValue: (url: string) =>
          Promise.resolve(new Response(JSON.stringify(
            url.includes("/donation/")
              ? { dashboard: "Donor dashboard" }
              : { state: { error: { title: "Error" } } },
          ), { status: 200 })),
      },
      { provide: FORM_TRANSLATE, useValue: (key: string) => key },
      { provide: DonationStore, useValue: store },
    ],
  });
  const fixture = TestBed.createComponent(DonationPage);
  fixture.detectChanges();
  const root = fixture.nativeElement as HTMLElement;
  await vi.waitFor(() => {
    fixture.detectChanges();
    expect(root.querySelector("form")).not.toBeNull();
  });
  const form = root.querySelector("form");
  const policy = root.querySelector<HTMLInputElement>("#donation-edit-policy");
  const confirmation = root.querySelector<HTMLInputElement>("#donation-edit-confirmation");
  expect(form).not.toBeNull();
  expect(policy).not.toBeNull();
  expect(confirmation).not.toBeNull();
  if (!form || !policy || !confirmation) throw new Error("Missing edit controls");

  form.dispatchEvent(new Event("submit"));
  await fixture.whenStable();
  expect(store.save).not.toHaveBeenCalled();

  policy.value = "approved-policy";
  policy.dispatchEvent(new Event("input"));
  confirmation.checked = true;
  confirmation.dispatchEvent(new Event("change"));
  form.dispatchEvent(new Event("submit"));
  await fixture.whenStable();
  expect(store.save).toHaveBeenCalledWith(
    expect.objectContaining({ foodName: "Synthetic meal" }),
    "approved-policy",
  );
});
