// Validates: Requirements 7.3, 7.7
import "./test-setup.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Component } from "@angular/core";
import { TestBed, type ComponentFixture } from "@angular/core/testing";
import { provideRouter } from "@angular/router";
import {
  I18N_CATALOG_FETCH,
  provideI18n,
  type CatalogFetch,
} from "@pantryloop/frontend/core/i18n";
import {
  NETWORK_STATUS,
  type NetworkStatusPort,
} from "@pantryloop/frontend/core/platform";
import type {
  Membership,
  RequestContext,
} from "@pantryloop/frontend/shared/models";
import { expectNoAxeViolations } from "@pantryloop/frontend/shared/testing";
import { BehaviorSubject } from "rxjs";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { initAngularTestEnvironment } from "./test-setup.ts";
import { ActiveOrganizationSwitcherComponent } from "./active-organization-switcher.component.ts";
import { OfflineBannerComponent } from "./offline-banner.component.ts";
import { SHELL_SESSION, type ShellSession } from "./shell-session.ts";

const shellEn = readFileSync(
  join(process.cwd(), "../i18n/src/assets/i18n/shell/en.json"),
  "utf8",
);
const catalogFetch: CatalogFetch = (url) =>
  Promise.resolve(
    url.endsWith("shell/en.json")
      ? new Response(shellEn, {
          status: 200,
          headers: { "content-type": "application/json" },
        })
      : new Response("{}", { status: 404 }),
  );

const member = (over: Partial<Membership>): Membership => ({
  organizationId: "org-1",
  organizationType: "DONOR",
  role: "DONOR_ADMIN",
  organizationStatus: "VERIFIED",
  ...over,
});

class FakeNetwork implements NetworkStatusPort {
  online: boolean;
  private readonly listeners = new Set<(online: boolean) => void>();
  constructor(online: boolean) {
    this.online = online;
  }
  onChange(listener: (online: boolean) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  set(online: boolean): void {
    this.online = online;
    this.listeners.forEach((listener) => {
      listener(online);
    });
  }
  get listenerCount(): number {
    return this.listeners.size;
  }
}

@Component({ standalone: true, template: "" })
class PageComponent {}

async function settle(fixture: ComponentFixture<unknown>): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve, 0));
    fixture.detectChanges();
  }
}

function configure(extra: readonly object[] = []): void {
  TestBed.configureTestingModule({
    providers: [
      provideRouter([{ path: "", component: PageComponent }]),
      provideI18n({ production: true }),
      { provide: I18N_CATALOG_FETCH, useValue: catalogFetch },
      ...extra,
    ],
  });
}

describe("OfflineBannerComponent", () => {
  beforeAll(() => initAngularTestEnvironment());
  afterEach(() => TestBed.resetTestingModule());

  test("shows while offline, has no dismiss control and hides when online", async () => {
    const network = new FakeNetwork(false);
    configure([{ provide: NETWORK_STATUS, useValue: network }]);
    const fixture = TestBed.createComponent(OfflineBannerComponent);
    await settle(fixture);
    const el = fixture.nativeElement as HTMLElement;

    const region = el.querySelector('[role="status"]');
    expect(region?.getAttribute("aria-live")).toBe("polite");
    expect(region?.textContent).toContain("You are offline");
    expect(el.querySelector("button, a, [tabindex]")).toBeNull();
    await expectNoAxeViolations(el);

    network.set(true);
    await settle(fixture);
    expect(el.textContent?.trim()).toBe("");
    expect(el.querySelector('[role="status"]')).not.toBeNull();

    network.set(false);
    await settle(fixture);
    expect(el.textContent).toContain("You are offline");

    fixture.destroy();
    // The subscription now belongs to the root ConnectivityService and ends with the injector.
    TestBed.resetTestingModule();
    expect(network.listenerCount).toBe(0);
  });

  test("renders nothing without a network status port", async () => {
    configure();
    const fixture = TestBed.createComponent(OfflineBannerComponent);
    await settle(fixture);
    expect((fixture.nativeElement as HTMLElement).textContent?.trim()).toBe("");
  });
});

describe("ActiveOrganizationSwitcherComponent", () => {
  beforeAll(() => initAngularTestEnvironment());
  afterEach(() => TestBed.resetTestingModule());

  function setupSwitcher(
    memberships: readonly Membership[],
    result: { ok: true } | { ok: false; code: string } = { ok: true },
  ) {
    const switchOrganization = vi.fn(() => Promise.resolve(result));
    const context = new BehaviorSubject<RequestContext | null>({
      userId: "u1",
      memberships,
      ...(memberships[0] !== undefined && {
        activeOrganizationId: memberships[0].organizationId,
      }),
    });
    const session: ShellSession = {
      context,
      activeOrganization: new BehaviorSubject<Membership | null>(
        memberships[0] ?? null,
      ),
      switchOrganization,
    };
    configure([{ provide: SHELL_SESSION, useValue: session }]);
    return { session, switchOrganization, context };
  }

  const TWO: readonly Membership[] = [
    member({ organizationId: "org-aaaaaaaa-1" }),
    member({
      organizationId: "org-bbbbbbbb-2",
      organizationType: "NGO",
      role: "NGO_ADMIN",
    }),
  ];

  test("is hidden with one membership", async () => {
    setupSwitcher([member({})]);
    const fixture = TestBed.createComponent(
      ActiveOrganizationSwitcherComponent,
    );
    await settle(fixture);
    expect(
      (fixture.nativeElement as HTMLElement).querySelector("select"),
    ).toBeNull();
  });

  test("lists only gateway memberships with a label and no private data", async () => {
    const { context } = setupSwitcher(TWO);
    const fixture = TestBed.createComponent(
      ActiveOrganizationSwitcherComponent,
    );
    await settle(fixture);
    const el = fixture.nativeElement as HTMLElement;

    const options = Array.from(el.querySelectorAll("option"));
    expect(options.map((o) => o.value)).toEqual([
      "org-aaaaaaaa-1",
      "org-bbbbbbbb-2",
    ]);
    expect(options[1]?.textContent?.trim()).toBe(
      "NGO - NGO administrator - org-bbbb",
    );
    expect(el.querySelector("label")?.textContent).toContain("Organization");
    expect(el.querySelector("select")?.labels?.length).toBe(1);
    await expectNoAxeViolations(el);

    context.next({ userId: "u1", memberships: [TWO[0] as Membership] });
    await settle(fixture);
    expect(el.querySelector("select")).toBeNull();
  });

  test("selecting an organization calls the switch flow", async () => {
    const { switchOrganization } = setupSwitcher(TWO);
    const fixture = TestBed.createComponent(
      ActiveOrganizationSwitcherComponent,
    );
    await settle(fixture);
    const select = (fixture.nativeElement as HTMLElement).querySelector(
      "select",
    ) as HTMLSelectElement;

    select.value = "org-bbbbbbbb-2";
    select.dispatchEvent(new Event("change"));
    await settle(fixture);

    expect(switchOrganization).toHaveBeenCalledExactlyOnceWith(
      "org-bbbbbbbb-2",
    );
  });

  test("a failed switch shows an error and restores the active selection", async () => {
    const { switchOrganization } = setupSwitcher(TWO, {
      ok: false,
      code: "NOT_A_MEMBER",
    });
    const fixture = TestBed.createComponent(
      ActiveOrganizationSwitcherComponent,
    );
    await settle(fixture);
    const el = fixture.nativeElement as HTMLElement;
    const select = el.querySelector("select") as HTMLSelectElement;

    select.value = "org-bbbbbbbb-2";
    select.dispatchEvent(new Event("change"));
    await settle(fixture);

    expect(switchOrganization).toHaveBeenCalledOnce();
    expect(select.value).toBe("org-aaaaaaaa-1");
    expect(el.textContent).toContain("Could not switch organization");
  });
});
