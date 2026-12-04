// Validates: Requirements 7.4, 12.3
import "./test-setup.ts";
import { Component } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { Router, provideRouter } from "@angular/router";
import type {
  Membership,
  RequestContext,
} from "@pantryloop/frontend/shared/models";
import { BehaviorSubject } from "rxjs";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { initAngularTestEnvironment } from "./test-setup.ts";
import {
  ActiveOrganizationSwitchService,
  ORGANIZATION_SWITCH_FAILED_KEY,
} from "./active-organization-switch.service.ts";
import {
  SHELL_SESSION,
  type ShellOperationResult,
  type ShellSession,
} from "./shell-session.ts";

@Component({ selector: "pl-page", template: "", standalone: true })
class PageComponent {}

const membership = (organizationId: string): Membership =>
  ({ organizationId }) as unknown as Membership;

/** Local stub of the port (core/layout may not import core/auth). */
function setup(result: () => Promise<ShellOperationResult>) {
  const active = new BehaviorSubject<Membership | null>(membership("org-a"));
  const switchOrganization = vi.fn(result);
  const session: ShellSession = {
    context: new BehaviorSubject<RequestContext | null>(null),
    activeOrganization: active,
    switchOrganization,
  };
  TestBed.configureTestingModule({
    providers: [
      provideRouter([
        { path: "", component: PageComponent },
        { path: "donor/:id", component: PageComponent },
      ]),
      { provide: SHELL_SESSION, useValue: session },
    ],
  });
  const router = TestBed.inject(Router);
  const navigate = vi.spyOn(router, "navigateByUrl");
  return {
    service: TestBed.inject(ActiveOrganizationSwitchService),
    router,
    navigate,
    switchOrganization,
  };
}

describe("ActiveOrganizationSwitchService", () => {
  beforeAll(() => initAngularTestEnvironment());
  afterEach(() => TestBed.resetTestingModule());

  test("navigates home with replaceUrl and no state on success", async () => {
    const { service, router, navigate } = setup(async () => ({ ok: true }));
    await router.navigateByUrl("/donor/7");
    navigate.mockClear();

    expect(await service.switchTo("org-b")).toEqual({ status: "switched" });
    expect(navigate).toHaveBeenCalledExactlyOnceWith("/", {
      replaceUrl: true,
    });
    expect(router.url).toBe("/");
  });

  test("failure returns a typed result with an i18n key and does not navigate", async () => {
    const { service, navigate } = setup(async () => ({
      ok: false,
      code: "ORGANIZATION_NOT_MEMBER",
    }));
    expect(await service.switchTo("org-x")).toEqual({
      status: "failed",
      code: "ORGANIZATION_NOT_MEMBER",
      messageKey: ORGANIZATION_SWITCH_FAILED_KEY,
    });
    expect(navigate).not.toHaveBeenCalled();
  });

  test("a rejecting adapter fails closed without navigation", async () => {
    const { service, navigate } = setup(() => Promise.reject(new Error("x")));
    expect(await service.switchTo("org-b")).toMatchObject({
      status: "failed",
      messageKey: ORGANIZATION_SWITCH_FAILED_KEY,
    });
    expect(navigate).not.toHaveBeenCalled();
  });

  test("the already-active organization is a no-op", async () => {
    const { service, navigate, switchOrganization } = setup(async () => ({
      ok: true,
    }));
    expect(await service.switchTo("org-a")).toEqual({ status: "unchanged" });
    expect(switchOrganization).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  test("a second switch while one runs does nothing (single-flight)", async () => {
    let release!: () => void;
    const { service, switchOrganization } = setup(
      () =>
        new Promise<ShellOperationResult>((resolve) => {
          release = () => resolve({ ok: true });
        }),
    );
    const first = service.switchTo("org-b");
    await vi.waitFor(() => expect(switchOrganization).toHaveBeenCalled());
    expect(await service.switchTo("org-c")).toEqual({ status: "inProgress" });
    release();
    expect(await first).toEqual({ status: "switched" });
    expect(switchOrganization).toHaveBeenCalledTimes(1);
  });
});
