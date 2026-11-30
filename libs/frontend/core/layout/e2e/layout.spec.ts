// Validates: Requirements 7.1, 7.5, 7.6, 13.9
// Real browser layout measurement of the Shell stylesheet (`SHELL_STYLES`) and the viewport helpers.
// The page is a static copy of the Shell template markup, not the Angular component, so this proves
// the CSS and helpers. The full application at 320px and 200% zoom is still task 41 (E2E).
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import {
  PSEUDO_EXPANSION_FACTOR,
  pseudoLocalizeMessage,
} from "../../i18n/src/pseudo-locale.ts";

// Playwright runs with the e2e directory as cwd (see the `test:layout` target).
const root = join(process.cwd(), "../../../../..");
const src = join(process.cwd(), "../src");

const tokensCss = ["tokens.css", "theme.css"]
  .map((f) =>
    readFileSync(join(root, "libs/frontend/shared/ui/src/tokens", f), "utf8"),
  )
  .join("\n");

function moduleSource(file: string): string {
  return stripTypeScriptTypes(readFileSync(join(src, file), "utf8"));
}

const shellStyles = ((): string => {
  const text = readFileSync(join(src, "shell-styles.ts"), "utf8");
  const marker = "export const SHELL_STYLES = `";
  const start = text.indexOf(marker) + marker.length;
  const end = text.lastIndexOf("`");
  return text.slice(start, end).replace(/:host/g, "pl-shell");
})();

const breakpoints = { medium: 600, expanded: 900, large: 1200 } as const;

const navItems = [
  "Donations",
  "Marketplace",
  "Reservations",
  "Fulfillment",
  "Impact",
];
const focusLinks = Array.from(
  { length: 60 },
  (_, i) =>
    `<li><a class="pl-test-link" href="#l${i}" id="l${i}">Link ${i}</a></li>`,
).join("");

type Text = (message: string) => string;
const plain: Text = (message) => message;

const page = (
  t: Text = plain,
  lang = "en",
): string => `<!doctype html><html lang="${lang}"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>${tokensCss}</style><style>body{margin:0;background:var(--pl-color-surface);color:var(--pl-color-text);font-family:var(--pl-font-family-base)}</style>
<style>${shellStyles}</style></head><body>
<pl-shell>
<div class="pl-shell">
  <header class="pl-shell__header"><div class="pl-shell__bar">
    <a class="pl-shell__brand" href="#">${t("PantryLoop")}</a>
    <div class="pl-shell__actions">
      <span class="pl-shell__notifications">${t("3 unread notifications")}</span>
      <label class="pl-shell__language"><span>${t("Language")}</span>
        <select class="pl-shell__language-select"><option>English</option><option>ગુજરાતી</option></select></label>
    </div></div></header>
  <nav class="pl-shell__nav" aria-label="Main"><ul class="pl-shell__nav-list">
    ${navItems.map((n) => `<li class="pl-shell__nav-item"><a class="pl-shell__nav-link" href="#${n}"><span class="pl-shell__icon"></span><span class="pl-shell__nav-label">${t(n)}</span></a></li>`).join("")}
  </ul></nav>
  <main class="pl-shell__main" id="pl-shell-main" tabindex="-1">
    <h1 class="pl-shell__heading">${t("A page heading that is long enough to wrap on a narrow screen")}</h1>
    <p>https://example.org/an/extremely/long/unbroken/address/that/must/wrap/instead/of/forcing/a/horizontal/scrollbar/${"x".repeat(80)}</p>
    <ul>${focusLinks}</ul>
  </main>
  <footer class="pl-shell__footer"><span>${t("PantryLoop")}</span></footer>
</div></pl-shell>
<script type="module">
${moduleSource("viewport-insets.ts")}
window.__insets = { applySafeAreaInsets, observeBottomNavigation };
</script></body></html>`;

async function open(
  p: Page,
  width: number,
  height: number,
  t: Text = plain,
  lang = "en",
): Promise<void> {
  await p.setViewportSize({ width, height });
  await p.emulateMedia({ reducedMotion: "reduce" });
  await p.setContent(page(t, lang));
  await p.evaluate(
    ([min]) => {
      const w = window as unknown as {
        __insets: {
          observeBottomNavigation: (
            nav: Element,
            root: Element,
            view: Window,
            min: number,
          ) => void;
        };
      };
      w.__insets.observeBottomNavigation(
        document.querySelector(".pl-shell__nav")!,
        document.documentElement,
        window,
        min as number,
      );
    },
    [breakpoints.medium],
  );
}

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
}

async function box(p: Page, selector: string): Promise<Box> {
  return p.evaluate((s) => {
    const r = document.querySelector(s)!.getBoundingClientRect();
    return {
      left: r.left,
      right: r.right,
      top: r.top,
      bottom: r.bottom,
      width: r.width,
      height: r.height,
    };
  }, selector);
}

async function noHorizontalScroll(p: Page): Promise<void> {
  const m = await p.evaluate(() => ({
    docScroll: document.documentElement.scrollWidth,
    docClient: document.documentElement.clientWidth,
    mainScroll:
      document.querySelector<HTMLElement>(".pl-shell__main")!.scrollWidth,
    mainClient:
      document.querySelector<HTMLElement>(".pl-shell__main")!.clientWidth,
  }));
  expect(m.docScroll, "document scrollWidth").toBeLessThanOrEqual(m.docClient);
  expect(m.mainScroll, "main scrollWidth").toBeLessThanOrEqual(m.mainClient);
}

test.describe("Shell layouts in a real browser", () => {
  test("compact 320x640: bottom bar, no horizontal scroll", async ({
    page: p,
  }) => {
    await open(p, 320, 640);
    const nav = await box(p, ".pl-shell__nav");
    expect(nav.width).toBeCloseTo(320, 0);
    // Sticky bar sits at the viewport bottom while the page is taller than the viewport.
    expect(nav.bottom).toBeCloseTo(640, 0);
    await noHorizontalScroll(p);
    // At the end of the page the bar is below main and footer (nothing covers the last content).
    await p.evaluate(() => {
      window.scrollTo(0, document.documentElement.scrollHeight);
    });
    const end = await box(p, ".pl-shell__nav");
    expect(end.top).toBeGreaterThanOrEqual(
      (await box(p, ".pl-shell__footer")).bottom - 0.5,
    );
    expect(end.top).toBeGreaterThanOrEqual(
      (await box(p, ".pl-shell__main")).bottom - 0.5,
    );
  });

  test("640 CSS px (a 1280px window at 200% zoom): side rail, no horizontal scroll", async ({
    page: p,
  }) => {
    await open(p, 640, 360);
    const nav = await box(p, ".pl-shell__nav");
    const main = await box(p, ".pl-shell__main");
    const header = await box(p, ".pl-shell__header");
    expect(nav.width).toBeCloseTo(88, 0); // 5.5rem
    expect(nav.left).toBeCloseTo(0, 0);
    expect(nav.top).toBeGreaterThanOrEqual(header.bottom - 0.5);
    expect(main.left).toBeGreaterThanOrEqual(nav.right - 0.5);
    await noHorizontalScroll(p);
  });

  for (const [name, width, expected] of [
    ["expanded", 1024, 224],
    ["large", 1280, 256],
  ] as const) {
    test(`${name} ${width}x800: side navigation ${expected}px wide`, async ({
      page: p,
    }) => {
      await open(p, width, 800);
      const nav = await box(p, ".pl-shell__nav");
      const main = await box(p, ".pl-shell__main");
      expect(nav.width).toBeCloseTo(expected, 0);
      expect(main.left).toBeGreaterThanOrEqual(nav.right - 0.5);
      await noHorizontalScroll(p);
    });
  }

  test("the layout switches exactly at the breakpoints", async ({
    page: p,
  }) => {
    for (const [width, navWidth] of [
      [breakpoints.medium - 1, breakpoints.medium - 1],
      [breakpoints.medium, 88],
      [breakpoints.expanded - 1, 88],
      [breakpoints.expanded, 224],
      [breakpoints.large - 1, 224],
      [breakpoints.large, 256],
    ] as const) {
      await open(p, width, 700);
      expect(
        (await box(p, ".pl-shell__nav")).width,
        `width ${width}`,
      ).toBeCloseTo(navWidth, 0);
    }
  });

  test("compact: scroll-padding equals the bar height and a focused element is not hidden", async ({
    page: p,
  }) => {
    await open(p, 320, 640);
    const nav = await box(p, ".pl-shell__nav");
    const padding = await p.evaluate(() =>
      parseFloat(
        getComputedStyle(document.documentElement).scrollPaddingBottom,
      ),
    );
    expect(padding).toBeCloseTo(nav.height, 0);

    // Scroll so the link sits under the bar (inside the viewport, behind the sticky bar), then
    // focus it: the browser must scroll it above the bar.
    const focusUnderBar = async (id: string): Promise<void> => {
      await p.evaluate((target) => {
        const el = document.getElementById(target)!;
        const bar = document.querySelector(".pl-shell__nav")!;
        const wanted = bar.getBoundingClientRect().top + 8;
        window.scrollBy(0, el.getBoundingClientRect().top - wanted);
      }, id);
      const before = await box(p, `#${id}`);
      expect(before.bottom, "link starts under the bar").toBeGreaterThan(
        nav.top,
      );
      await p.evaluate((target) => {
        document.getElementById(target)!.focus();
      }, id);
      await p.waitForTimeout(150);
    };
    await focusUnderBar("l30");
    const link = await box(p, "#l30");
    const bar = await box(p, ".pl-shell__nav");
    expect(link.bottom).toBeLessThanOrEqual(bar.top + 0.5);

    // The check is sensitive: without the scroll padding the same focus stays under the bar.
    await p.evaluate(() => {
      document.documentElement.style.setProperty(
        "scroll-padding-block-end",
        "0px",
      );
    });
    await focusUnderBar("l45");
    const hidden = await box(p, "#l45");
    const bar2 = await box(p, ".pl-shell__nav");
    expect(hidden.bottom).toBeGreaterThan(bar2.top + 0.5);
  });

  test("scroll-padding is removed in the side layouts", async ({ page: p }) => {
    await open(p, 1280, 800);
    const padding = await p.evaluate(() =>
      document.documentElement.style.getPropertyValue(
        "scroll-padding-block-end",
      ),
    );
    expect(padding).toBe("");
  });

  test("safe-area variables from the platform adapter pad the bar and header", async ({
    page: p,
  }) => {
    await open(p, 320, 640);
    // The reduced-motion token rule sets `transition-duration: 0.01ms`, not 0, so a padding change
    // starts a (tiny) CSS transition and getComputedStyle returns the start value until it ends.
    // The stylesheet is correct; the test waits for those transitions to finish before reading.
    const read = (): Promise<{ bottom: number; top: number; left: number }> =>
      p.evaluate(async () => {
        await Promise.all(document.getAnimations().map((a) => a.finished));
        const nav = getComputedStyle(document.querySelector(".pl-shell__nav")!);
        const head = getComputedStyle(
          document.querySelector(".pl-shell__header")!,
        );
        return {
          bottom: parseFloat(nav.paddingBottom),
          top: parseFloat(head.paddingTop),
          left: parseFloat(nav.paddingLeft),
        };
      });
    expect(await read()).toEqual({ bottom: 0, top: 0, left: 0 });
    const before = await box(p, ".pl-shell__nav");
    await p.evaluate(() => {
      (
        window as unknown as {
          __insets: { applySafeAreaInsets: (r: Element, s: object) => void };
        }
      ).__insets.applySafeAreaInsets(document.documentElement, {
        top: 47,
        right: 0,
        bottom: 34,
        left: 12,
      });
    });
    expect(await read()).toEqual({ bottom: 34, top: 47, left: 12 });
    const after = await box(p, ".pl-shell__nav");
    expect(after.height).toBeCloseTo(before.height + 34, 0);
    const padding = await p.evaluate(() =>
      parseFloat(
        getComputedStyle(document.documentElement).scrollPaddingBottom,
      ),
    );
    expect(padding).toBeCloseTo(after.height, 0);
    await noHorizontalScroll(p);
  });
});

// Pseudo-locale en-XA (Requirement 13.9, PL-001 task 25.6): the same static Shell markup with every
// string passed through `pseudoLocalizeMessage` from core/i18n (at least 40% longer, accented, with
// bracket markers). This measures real widths; the jsdom test (`src/shell-pseudo-locale.test.ts`)
// cannot. It does not render the Angular component, so it proves the stylesheet, not the template.
const pseudo: Text = (message) => pseudoLocalizeMessage(message);

interface PseudoMeasure {
  readonly spills: string[];
  readonly navScrolls: boolean;
  readonly labelsOutsideLink: string[];
  readonly overlaps: string[];
}

async function measurePseudo(p: Page): Promise<PseudoMeasure> {
  return p.evaluate(() => {
    const name = (el: Element): string =>
      `${el.tagName.toLowerCase()}${
        typeof el.className === "string" && el.className !== ""
          ? "." + el.className.trim().split(/\s+/).join(".")
          : ""
      }`;
    const nav = document.querySelector<HTMLElement>(".pl-shell__nav")!;
    // Elements whose content is wider than their box. The compact bottom bar is a horizontally
    // scrollable container by design and is reported separately.
    const spills = Array.from(document.body.querySelectorAll<HTMLElement>("*"))
      .filter(
        (el) =>
          el !== nav &&
          !el.closest(".pl-shell__live") &&
          el.clientWidth > 0 &&
          el.scrollWidth > el.clientWidth + 1,
      )
      .map((el) => `${name(el)} ${el.scrollWidth}>${el.clientWidth}`);
    const labelsOutsideLink = Array.from(
      document.querySelectorAll<HTMLElement>(".pl-shell__nav-link"),
    ).flatMap((link) => {
      const outer = link.getBoundingClientRect();
      return Array.from(link.querySelectorAll(".pl-shell__nav-label")).flatMap(
        (label) => {
          const r = label.getBoundingClientRect();
          return r.left < outer.left - 1 || r.right > outer.right + 1
            ? [
                `${label.textContent ?? ""} ${r.left}-${r.right} vs ${outer.left}-${outer.right}`,
              ]
            : [];
        },
      );
    });
    const intersects = (a: DOMRect, b: DOMRect): boolean =>
      a.width > 0 &&
      a.height > 0 &&
      b.width > 0 &&
      b.height > 0 &&
      a.left + 1 < b.right &&
      b.left + 1 < a.right &&
      a.top + 1 < b.bottom &&
      b.top + 1 < a.bottom;
    const groups: Element[][] = [
      // The four Shell regions.
      ["header", "nav", "main", "footer"].map((s) =>
        document.querySelector(`.pl-shell > ${s}`)!,
      ),
      Array.from(document.querySelector(".pl-shell__bar")!.children),
      Array.from(document.querySelector(".pl-shell__actions")!.children),
      Array.from(document.querySelectorAll(".pl-shell__nav-item")),
      Array.from(document.querySelector(".pl-shell__language")!.children),
    ];
    const overlaps = groups.flatMap((group) =>
      group.flatMap((a, i) =>
        group
          .slice(i + 1)
          .flatMap((b) =>
            intersects(a.getBoundingClientRect(), b.getBoundingClientRect())
              ? [`${name(a)} <-> ${name(b)}`]
              : [],
          ),
      ),
    );
    return {
      spills,
      navScrolls: nav.scrollWidth > nav.clientWidth + 1,
      labelsOutsideLink,
      overlaps,
    };
  });
}

test.describe("Shell under the pseudo-locale en-XA in a real browser", () => {
  test("the pseudo strings are at least 40% longer than the English ones", async ({
    page: p,
  }) => {
    await open(p, 1024, 800, pseudo, "en-XA");
    const labels = await p.$$eval(".pl-shell__nav-label", (els) =>
      els.map((el) => el.textContent ?? ""),
    );
    expect(labels).toHaveLength(navItems.length);
    labels.forEach((label, i) => {
      const source = navItems[i] ?? "";
      expect(label.length, source).toBeGreaterThanOrEqual(
        Math.ceil(source.length * PSEUDO_EXPANSION_FACTOR),
      );
      expect(label).toMatch(/^\[.*~.*\]$/);
    });
    const h1 = await p.textContent("h1");
    expect(h1?.length).toBeGreaterThanOrEqual(
      Math.ceil(
        "A page heading that is long enough to wrap on a narrow screen".length *
          PSEUDO_EXPANSION_FACTOR,
      ),
    );
    expect(await p.getAttribute("html", "lang")).toBe("en-XA");
  });

  for (const [name, width, height] of [
    ["compact 320x640", 320, 640],
    ["side rail 600x700", 600, 700],
    ["expanded 1024x800", 1024, 800],
    ["large 1280x800", 1280, 800],
  ] as const) {
    test(`${name}: no horizontal overflow, no clipped text, no overlapping regions`, async ({
      page: p,
    }) => {
      await open(p, width, height);
      const english = await measurePseudo(p);
      await open(p, width, height, pseudo, "en-XA");
      await noHorizontalScroll(p);
      // Compact: the sticky bottom bar covers the end of `main` until the page is scrolled to its end.
      await p.evaluate(() => {
        window.scrollTo(0, document.documentElement.scrollHeight);
      });
      const measured = await measurePseudo(p);
      expect(measured.spills, "content wider than its box").toEqual(
        english.spills,
      );
      expect(measured.labelsOutsideLink, "nav label outside its link").toEqual(
        [],
      );
      expect(measured.overlaps, "overlapping boxes").toEqual([]);
      // Pseudo text must not introduce scrolling of the navigation that English does not have.
      expect(measured.navScrolls).toBe(english.navScrolls);
    });
  }
});
