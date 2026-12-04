// Validates: Requirements 10.6, 15.1
import { ApplicationInitStatus } from "@angular/core";
import { TestBed, type ComponentFixture } from "@angular/core/testing";
import { Router } from "@angular/router";
import { AUTH_ADAPTER } from "@pantryloop/frontend/core/auth";
import { createFakeAuthAdapter } from "@pantryloop/frontend/core/auth/testing";
import { I18N_CATALOG_FETCH } from "@pantryloop/frontend/core/i18n";
import type { RuntimeConfig } from "@pantryloop/frontend/shared/models";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { initAngularTestEnvironment } from "../../test-setup.ts";
import { diskCatalogFetch } from "../../test-support/disk-catalog-fetch.ts";
import { createAppConfig } from "../app.config.ts";
import { LoginPageComponent, loginFailureKey } from "./login-page.component.ts";

const runtimeConfig: RuntimeConfig = {
  apiBaseUrl: "https://api.example.test",
  environmentName: "development",
  defaultLocale: "en",
  enabledLocales: ["en"],
  defaultTimeZone: "Asia/Kolkata",
  featureFlags: {},
};

const PASSWORD = "correct horse battery staple";

beforeAll(() => {
  initAngularTestEnvironment();
});
afterEach(() => {
  TestBed.resetTestingModule();
});

async function render() {
  const adapter = createFakeAuthAdapter({
    accounts: [
      {
        credentials: { email: "ngo@example.test", password: PASSWORD },
        context: {
          userId: "u-1",
          memberships: [
            {
              organizationId: "org-1",
              organizationType: "NGO",
              role: "NGO_ADMIN",
              organizationStatus: "VERIFIED",
            },
          ],
          activeOrganizationId: "org-1",
        },
      },
    ],
  });
  TestBed.configureTestingModule({
    providers: [
      ...(createAppConfig(runtimeConfig).providers ?? []),
      { provide: I18N_CATALOG_FETCH, useValue: diskCatalogFetch },
      { provide: AUTH_ADAPTER, useValue: adapter },
    ],
  });
  await TestBed.inject(ApplicationInitStatus).donePromise;
  const navigate = vi
    .spyOn(TestBed.inject(Router), "navigateByUrl")
    .mockResolvedValue(true);
  const fixture: ComponentFixture<LoginPageComponent> =
    TestBed.createComponent(LoginPageComponent);
  const root = fixture.nativeElement as HTMLElement;
  document.body.appendChild(root);
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 6; i += 1) {
      await fixture.whenStable();
      await new Promise((resolve) => setTimeout(resolve, 0));
      fixture.detectChanges();
    }
  };
  await settle();
  const input = (id: string): HTMLInputElement =>
    root.querySelector<HTMLInputElement>(`#${id}`) as HTMLInputElement;
  const type = (id: string, value: string): void => {
    const el = input(id);
    el.value = value;
    el.dispatchEvent(new Event("input"));
  };
  const submit = async (): Promise<void> => {
    root.querySelector("form")?.dispatchEvent(new Event("submit"));
    await settle();
  };
  return { adapter, navigate, root, input, type, submit, fixture };
}

describe("login form", () => {
  test("labels both fields from the catalog and keeps the password field password-manager compatible", async () => {
    const { root, input } = await render();
    expect(root.querySelector("label[for=login-email]")?.textContent).toContain(
      "Email address",
    );
    expect(
      root.querySelector("label[for=login-password]")?.textContent,
    ).toContain("Password");
    expect(input("login-email").autocomplete).toBe("username");
    const password = input("login-password");
    expect(password.type).toBe("password");
    expect(password.getAttribute("autocomplete")).toBe("current-password");
    expect(password.name).toBe("password");
  });

  test("does not block paste into the password field", async () => {
    const { input } = await render();
    for (const name of ["paste", "copy", "cut", "drop"]) {
      const event = new Event(name, { bubbles: true, cancelable: true });
      input("login-password").dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
    }
  });

  test("an empty submit shows required errors and calls nothing", async () => {
    const { adapter, root, submit, input } = await render();
    await submit();
    expect(adapter.calls).not.toContain("login");
    expect(root.textContent).toContain("Enter your email address.");
    expect(document.activeElement).toBe(input("login-email"));
  });

  test("valid credentials call AuthAdapter.login, clear the form and go home", async () => {
    const { adapter, navigate, type, submit, input } = await render();
    type("login-email", " ngo@example.test ");
    type("login-password", PASSWORD);
    await submit();
    expect(adapter.calls).toContain("login");
    expect(adapter.currentState).toBe("authenticated");
    expect(navigate).toHaveBeenCalledWith("/");
    expect(input("login-password").value).toBe("");
  });

  test("rejected credentials show one generic message, clear the password and focus it", async () => {
    const { adapter, root, type, submit, input } = await render();
    type("login-email", "ngo@example.test");
    type("login-password", "wrong");
    await submit();
    expect(adapter.currentState).not.toBe("authenticated");
    const alert = root.querySelector("#login-failure");
    expect(alert?.getAttribute("role")).toBe("alert");
    expect(alert?.textContent).toContain(
      "The email address or password is not correct.",
    );
    expect(input("login-password").value).toBe("");
    expect(input("login-email").value).toBe("ngo@example.test");
    expect(document.activeElement).toBe(input("login-password"));
  });
});

// Validates: Requirements 10.7
describe("login form accessible error association", () => {
  test("no field is marked invalid before a submit attempt", async () => {
    const { input } = await render();
    for (const id of ["login-email", "login-password"]) {
      expect(input(id).hasAttribute("aria-invalid")).toBe(false);
      expect(input(id).getAttribute("aria-describedby") ?? "").not.toContain(
        `${id}-error`,
      );
    }
  });

  test("an empty submit marks both fields invalid and ties each to its visible error", async () => {
    const { root, submit, input } = await render();
    await submit();
    for (const id of ["login-email", "login-password"]) {
      const field = input(id);
      expect(field.getAttribute("aria-invalid")).toBe("true");
      const ids = (field.getAttribute("aria-describedby") ?? "").split(/\s+/);
      expect(ids).toContain(`${id}-error`);
      const error = root.querySelector(`#${id}-error`);
      expect(error).not.toBeNull();
      expect(error?.textContent?.trim()).not.toBe("");
    }
    expect(root.querySelector("#login-email-error")?.textContent).toContain(
      "Enter your email address.",
    );
  });

  test("an invalid email format is described by its own error", async () => {
    const { root, type, submit, input } = await render();
    type("login-email", "not-an-email");
    type("login-password", PASSWORD);
    await submit();
    expect(input("login-email").getAttribute("aria-invalid")).toBe("true");
    expect(input("login-email").getAttribute("aria-describedby")).toContain(
      "login-email-error",
    );
    expect(root.querySelector("#login-email-error")).not.toBeNull();
    expect(input("login-password").hasAttribute("aria-invalid")).toBe(false);
    expect(document.activeElement).toBe(input("login-email"));
  });

  test("submit focuses the first invalid field, which is the password when only it is empty", async () => {
    const { type, submit, input } = await render();
    type("login-email", "ngo@example.test");
    await submit();
    expect(input("login-email").hasAttribute("aria-invalid")).toBe(false);
    expect(input("login-password").getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(input("login-password"));
  });

  test("fixing a field removes its invalid state and error association", async () => {
    const { root, type, submit, input, fixture } = await render();
    await submit();
    type("login-email", "ngo@example.test");
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(input("login-email").hasAttribute("aria-invalid")).toBe(false);
    expect(root.querySelector("#login-email-error")).toBeNull();
    expect(
      input("login-email").getAttribute("aria-describedby") ?? "",
    ).not.toContain("login-email-error");
  });
});

test("failure codes map to stable message keys, unknown codes to the generic one", () => {
  expect(loginFailureKey("INVALID_CREDENTIALS")).toBe(
    "auth.login.errors.invalidCredentials",
  );
  expect(loginFailureKey("NETWORK_ERROR")).toBe("auth.login.errors.network");
  expect(loginFailureKey("anything else")).toBe("auth.login.errors.unexpected");
});
