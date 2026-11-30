// Validates: Requirements 35.2, 35.3 (axe in light and dark; production exclusion is proven by
// tools/scripts/web-build-profiles.test.mjs)
import { provideZonelessChangeDetection } from "@angular/core";
import { TestBed, type ComponentFixture } from "@angular/core/testing";
import { TranslocoService } from "@jsverse/transloco";
import {
  I18N_CATALOG_FETCH,
  provideI18n,
} from "@pantryloop/frontend/core/i18n";
import type { RuntimeConfig } from "@pantryloop/frontend/shared/models";
import { expectNoAxeViolations } from "@pantryloop/frontend/shared/testing";
import { ThemeService, UI_TRANSLATE } from "@pantryloop/frontend/shared/ui";
import { afterEach, beforeAll, describe, expect, test } from "vitest";
import { RUNTIME_CONFIG } from "../../bootstrap/runtime-config.token.ts";
import { initAngularTestEnvironment } from "../../test-setup.ts";
import { diskCatalogFetch } from "../../test-support/disk-catalog-fetch.ts";
import { GalleryComponent, GALLERY_ROUTE_MARKER } from "./gallery.component.ts";
import { GALLERY_CONTENT_MARKER } from "./gallery-text.ts";

const runtimeConfig: RuntimeConfig = {
  apiBaseUrl: "https://api.example.test",
  environmentName: "development",
  defaultLocale: "en",
  enabledLocales: ["en", "gu", "hi"],
  defaultTimeZone: "Asia/Kolkata",
  featureFlags: {},
};

beforeAll(() => {
  initAngularTestEnvironment();
});
afterEach(() => {
  TestBed.resetTestingModule();
  document.body.innerHTML = "";
  document.documentElement.removeAttribute("data-theme");
});

async function settle(fixture: ComponentFixture<unknown>): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve, 0));
    fixture.detectChanges();
  }
}

async function render(): Promise<{
  fixture: ComponentFixture<GalleryComponent>;
  host: HTMLElement;
}> {
  TestBed.configureTestingModule({
    providers: [
      provideZonelessChangeDetection(),
      { provide: RUNTIME_CONFIG, useValue: runtimeConfig },
      ...provideI18n({
        production: false,
        pseudoLocale: true,
        defaultLocale: "en",
      }),
      { provide: I18N_CATALOG_FETCH, useValue: diskCatalogFetch },
      {
        // The application provides this in app.config.ts; the gallery wraps it.
        provide: UI_TRANSLATE,
        useFactory: () => {
          const transloco = TestBed.inject(TranslocoService);
          return (key: string): string => transloco.translate(key);
        },
      },
    ],
  });
  const fixture = TestBed.createComponent(GalleryComponent);
  document.body.appendChild(fixture.nativeElement as HTMLElement);
  await settle(fixture);
  return { fixture, host: fixture.nativeElement as HTMLElement };
}

const count = (host: HTMLElement, selector: string): number =>
  host.querySelectorAll(selector).length;

describe("development component gallery (Requirements 35.2, 35.3)", () => {
  test("carries the markers that the production bundle test looks for", async () => {
    const { host } = await render();
    const root = host.querySelector("[data-gallery]");
    expect(root?.getAttribute("data-gallery")).toBe(GALLERY_ROUTE_MARKER);
    expect(root?.getAttribute("data-gallery-content")).toBe(
      GALLERY_CONTENT_MARKER,
    );
  });

  test("renders every UI_Library component, and every state in the card, list and page variants", async () => {
    const { host } = await render();
    expect(count(host, "pl-button")).toBeGreaterThanOrEqual(6);
    expect(count(host, "pl-card")).toBeGreaterThanOrEqual(2);
    expect(count(host, "pl-form-field")).toBe(3);
    for (const variant of ["card", "list", "page"]) {
      const section = host.querySelector(
        `[aria-labelledby="gallery-states-${variant}"]`,
      ) as HTMLElement;
      expect(section, `${variant} section`).not.toBeNull();
      for (const tag of [
        "pl-loading-state",
        "pl-empty-state",
        "pl-offline-state",
        "pl-forbidden-state",
      ]) {
        expect(count(section, tag), `${tag} in ${variant}`).toBe(1);
      }
      expect(count(section, "pl-error-state")).toBe(2);
      expect(
        section.querySelector(`[data-variant="${variant}"]`),
      ).not.toBeNull();
    }
    // The loading indicator is visible immediately (delayMs 0) and text comes from the catalogs.
    expect(host.textContent).toContain("Loading");
    expect(host.textContent).toContain("You do not have access");
    expect(host.textContent).toContain("We could not reach the server");
  });

  test("shows the form field error state and the gallery-only text", async () => {
    const { host } = await render();
    const alert = host.querySelector("pl-form-field [role=alert]");
    expect(alert?.textContent?.trim()).toBe(
      "Enter a quantity greater than zero.",
    );
    expect(
      host.querySelector("#gallery-quantity")?.getAttribute("aria-invalid"),
    ).toBe("true");
    expect(host.textContent).toContain("No donations yet (card)");
  });

  test("renders the sample error without the correlation id or the server code", async () => {
    const { host } = await render();
    expect(host.textContent).not.toContain("gallery-sample-correlation-id");
    expect(host.textContent).not.toContain("FORBIDDEN");
  });

  test("the theme switch applies light, dark and system through ThemeService", async () => {
    const { fixture, host } = await render();
    const theme = TestBed.inject(ThemeService);
    const radio = (value: string): HTMLInputElement =>
      host.querySelector(
        `input[name="gallery-theme"][value="${value}"]`,
      ) as HTMLInputElement;
    expect(host.querySelectorAll('input[name="gallery-theme"]').length).toBe(3);
    for (const value of ["dark", "light"] as const) {
      radio(value).click();
      await settle(fixture);
      expect(theme.mode()).toBe(value);
      expect(document.documentElement.getAttribute("data-theme")).toBe(value);
      expect(radio(value).checked).toBe(true);
    }
    radio("system").click();
    await settle(fixture);
    expect(theme.mode()).toBe("system");
  });

  test("the locale switcher offers the enabled locales and the pseudo-locale en-XA", async () => {
    const { host } = await render();
    const values = Array.from(
      host.querySelectorAll<HTMLInputElement>('input[name="gallery-locale"]'),
    ).map((input) => input.value);
    expect(values).toEqual(["en", "gu", "hi", "en-XA"]);
  });

  test("switching to en-XA re-renders the components with pseudo-localized text", async () => {
    const { fixture, host } = await render();
    const radio = host.querySelector(
      'input[name="gallery-locale"][value="en-XA"]',
    ) as HTMLInputElement;
    radio.click();
    await settle(fixture);
    expect(TestBed.inject(TranslocoService).getActiveLang()).toBe("en-XA");
    expect(radio.checked).toBe(true);
    const forbidden = host.querySelector("pl-forbidden-state")?.textContent;
    expect(forbidden).toContain("[");
    expect(forbidden).toContain("~");
    // Gallery-only text is pseudo-localized too.
    expect(host.querySelector("pl-empty-state")?.textContent).toContain("[");
    expect(host.textContent).toContain("prefers-reduced-motion");
  });

  test("notes the reduced-motion behavior", async () => {
    const { host } = await render();
    expect(host.textContent).toContain("Reduced motion");
  });

  for (const mode of ["light", "dark"] as const) {
    test(`has no axe violations in the ${mode} theme`, async () => {
      const { fixture, host } = await render();
      await TestBed.inject(ThemeService).setMode(mode);
      await settle(fixture);
      expect(document.documentElement.getAttribute("data-theme")).toBe(mode);
      await expectNoAxeViolations(host);
    });
  }

  test("has no axe violations under the pseudo-locale", async () => {
    const { fixture, host } = await render();
    TestBed.inject(TranslocoService).setActiveLang("en-XA");
    await settle(fixture);
    await expectNoAxeViolations(host);
  });
});
