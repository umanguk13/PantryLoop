import { getTestBed, TestBed } from "@angular/core/testing";
import {
  BrowserTestingModule,
  platformBrowserTesting,
} from "@angular/platform-browser/testing";
import { TranslocoService } from "@jsverse/transloco";
import { SessionScope } from "@pantryloop/frontend/core/auth";
import { provideI18n } from "@pantryloop/frontend/core/i18n";
import { FORM_TRANSLATE } from "@pantryloop/frontend/shared/forms";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { OrganizationFormComponent } from "./organization-form.component.ts";

beforeAll(() =>
  getTestBed().initTestEnvironment(
    BrowserTestingModule,
    platformBrowserTesting(),
  ),
);
afterEach(() => TestBed.resetTestingModule());

function render() {
  TestBed.configureTestingModule({
    providers: [
      ...provideI18n({ production: true }),
      { provide: FORM_TRANSLATE, useValue: (key: string) => key },
    ],
  });
  TestBed.inject(TranslocoService).setTranslation(
    {
      organization: {
        save: "Save",
        register: "Register",
        invalidField: "Enter a valid value",
      },
    },
    "en",
  );
  const fixture = TestBed.createComponent(OrganizationFormComponent);
  fixture.detectChanges();
  const root = fixture.nativeElement as HTMLElement;
  document.body.appendChild(root);
  const form = root.querySelector("form");
  if (form === null) throw new Error("Missing organization form");
  const submit = vi.fn();
  fixture.componentInstance.submitted.subscribe(submit);
  const type = (id: string, value: string) => {
    const input = root.querySelector<HTMLInputElement>(`#${id}`);
    if (input === null) throw new Error(`Missing input ${id}`);
    input.value = value;
    input.dispatchEvent(new Event("input"));
    fixture.detectChanges();
  };
  return {
    fixture,
    root,
    form,
    submit,
    type,
    scope: TestBed.inject(SessionScope),
  };
}

test("invalid submission focuses a labelled required field and emits no mutation", () => {
  const { root, form, submit, fixture } = render();
  form.dispatchEvent(new Event("submit"));
  fixture.detectChanges();
  expect(submit).not.toHaveBeenCalled();
  const input = root.querySelector("#organization-legalName");
  expect(document.activeElement).toBe(input);
  expect(input?.getAttribute("aria-invalid")).toBe("true");
  expect(
    root.querySelector("label[for=organization-legalName]"),
  ).not.toBeNull();
});
test("valid submission emits normalized values and pending prevents a second submission", async () => {
  const { root, form, fixture, submit, type, scope } = render();
  type("organization-legalName", "  Synthetic Charity  ");
  type("organization-displayName", "Synthetic Public");
  form.dispatchEvent(new Event("submit"));
  expect(submit).toHaveBeenCalledWith(
    expect.objectContaining({
      legalName: "Synthetic Charity",
      organizationType: "DONOR",
    }),
  );
  fixture.componentRef.setInput("pending", true);
  fixture.detectChanges();
  form.dispatchEvent(new Event("submit"));
  expect(submit).toHaveBeenCalledTimes(1);
  expect(root.querySelector("fieldset")?.disabled).toBe(true);
  await scope.clearAll("signOut");
  fixture.detectChanges();
  expect(
    root.querySelector<HTMLInputElement>("#organization-legalName")?.value,
  ).toBe("");
  fixture.componentRef.setInput("pending", false);
  fixture.detectChanges();
  type("organization-legalName", "Next Synthetic Organization");
  type("organization-displayName", "Next Public Name");
  form.dispatchEvent(new Event("submit"));
  expect(submit).toHaveBeenCalledTimes(2);
});
