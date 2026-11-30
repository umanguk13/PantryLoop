// Validates: Requirements 13.9, 10.2
// Pseudo-locale (en-XA, 40% longer strings) layout check of the Shell. Task 11.8 deferred the Shell
// part to this task. jsdom performs no layout, so only the style-based checks of
// `expectNoClippingUnderPseudoLocale` run here (`measured` is false). The measured check, with real
// widths, is in `e2e/layout.spec.ts` (`pnpm nx run core-layout:test:layout`).
import "./test-setup.ts";
import { TestBed } from "@angular/core/testing";
import { TranslocoService } from "@jsverse/transloco";
import { PSEUDO_EXPANSION_FACTOR } from "@pantryloop/frontend/core/i18n";
import { NETWORK_STATUS } from "@pantryloop/frontend/core/platform";
import {
  expectNoClippingUnderPseudoLocale,
  findTruncationRisks,
} from "@pantryloop/frontend/shared/testing";
import { afterEach, beforeAll, describe, expect, test } from "vitest";
import { initAngularTestEnvironment } from "./test-setup.ts";
import {
  feature,
  featureCatalog,
  go,
  heading,
  live,
  member,
  navLabels,
  parseCatalog,
  SHELL_EN,
  setupShell,
  settle,
  type ShellSetup,
} from "./shell-test-harness.ts";

const SHELL = parseCatalog(SHELL_EN) as Record<string, string>;

const FEATURES = [
  feature("donor", 10),
  feature("ngo", 20),
  feature("delivery", 30),
];
const CATALOGS = {
  "donor/en": featureCatalog("Donor home", "Donations"),
  "ngo/en": featureCatalog("NGO home", "Marketplace"),
  "delivery/en": featureCatalog("Delivery home", "Fulfillment"),
};

const offline = {
  online: false,
  onChange: (): (() => void) => () => undefined,
};

const longest = (...labels: string[]): number =>
  Math.max(...labels.map((label) => label.length));

describe("Shell under the pseudo-locale en-XA (Requirement 13.9)", () => {
  beforeAll(() => {
    initAngularTestEnvironment();
  });
  afterEach(() => {
    TestBed.resetTestingModule();
    document.title = "";
  });

  async function mountPseudoShell(host: HTMLElement): Promise<ShellSetup> {
    const s = await setupShell({
      features: FEATURES,
      catalogs: CATALOGS,
      i18n: { production: false, pseudoLocale: true },
      routes: [{ path: "**", children: [] }],
      context: {
        userId: "user-1",
        activeOrganizationId: "o1",
        // Two memberships, so the organization switcher renders with the longest role labels.
        memberships: [
          member({ organizationId: "o1", role: "DELIVERY_ADMIN" }),
          member({ organizationId: "o2", role: "DONOR_ADMIN" }),
        ],
      },
      extraProviders: [{ provide: NETWORK_STATUS, useValue: offline }],
    });
    host.appendChild(s.root);
    s.fixture.componentRef.setInput("enabledLocales", ["en", "gu"]);
    s.fixture.componentRef.setInput("notificationCount", 12);
    TestBed.inject(TranslocoService).setActiveLang("en-XA");
    await settle(s.fixture);
    await go(s, "/");
    await go(s, "/donor");
    return s;
  }

  test("renders expanded text everywhere and has no clipping or truncation risk", async () => {
    const result = await expectNoClippingUnderPseudoLocale(
      async (host) => {
        const { root } = await mountPseudoShell(host);
        const skip = root.querySelector(".pl-shell__skip")?.textContent?.trim();
        expect(skip).toContain("[");
        expect(skip).toContain("~");
        expect(skip?.length).toBeGreaterThanOrEqual(
          Math.ceil(
            (SHELL["skipToContent"]?.length ?? 0) * PSEUDO_EXPANSION_FACTOR,
          ),
        );
        // Navigation labels come from feature catalogs and are expanded too.
        const labels = navLabels(root);
        expect(labels).toHaveLength(3);
        for (const label of labels) expect(label).toMatch(/^\[.*~.*\]$/);
        expect(longest(...labels)).toBeGreaterThanOrEqual(
          Math.ceil("Marketplace".length * PSEUDO_EXPANSION_FACTOR),
        );
        // Heading, announcement and document title use the expanded text, and focus still moved.
        expect(heading(root).textContent).toMatch(/^\s*\[.*~.*\]\s*$/);
        expect(live(root)).toMatch(/^\[.*~.*\]$/);
        expect(document.title).toMatch(/\[.*~.*\]/);
        expect(document.activeElement).toBe(heading(root));
        expect(root.querySelector("pl-offline-banner")?.textContent).toMatch(
          /\[.*~.*\]/,
        );
        expect(
          root.querySelector(".pl-shell__notifications")?.textContent,
        ).toMatch(/\[.*~.*\]/);
      },
      // The live region is visually hidden on purpose (1px, clipped) and is not visible text.
      { ignoreSelector: ".pl-shell__live" },
    );

    // Honest report: jsdom has no layout, so no width was measured.
    expect(result.measured).toBe(false);
    expect(result.host.lang).toBe("en-XA");
    expect(result.violations).toEqual([]);
  });
  test("the style check sees the Shell stylesheet: it flags the visually hidden live region when not ignored", async () => {
    let shell: ShellSetup | undefined;
    await expectNoClippingUnderPseudoLocale(
      async (host) => {
        shell = await mountPseudoShell(host);
        const risks = findTruncationRisks(host);
        // Without the ignore, exactly the live region (nowrap, hidden overflow, 1px) is reported.
        expect(risks.map((r) => r.path)).toEqual([
          expect.stringContaining("pl-shell__live"),
        ]);
      },
      { ignoreSelector: ".pl-shell__live" },
    );
    expect(shell).toBeDefined();
  });
});
