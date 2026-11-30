// Accessibility helper (PL-001 task 42.3, Requirement 10.8). Injects axe-core into the page under test
// and fails on serious or critical violations of the WCAG 2.2 AA rule tags.
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";

// Playwright runs with apps/frontend/e2e as cwd (see the `e2e` target).
const AXE_PATH = join(
  process.cwd(),
  "../../../node_modules/axe-core/axe.min.js",
);

export const WCAG_22_AA_TAGS = [
  "wcag2a",
  "wcag2aa",
  "wcag21a",
  "wcag21aa",
  "wcag22aa",
] as const;

export interface AxeFinding {
  readonly id: string;
  readonly impact: string | null;
  readonly targets: readonly string[];
}

interface AxeRunResult {
  violations: {
    id: string;
    impact: string | null;
    nodes: { target: unknown[] }[];
  }[];
}

/** Runs axe on the current page state and returns serious and critical violations only. */
export async function seriousViolations(page: Page): Promise<AxeFinding[]> {
  if (!(await page.evaluate(() => "axe" in window))) {
    await page.addScriptTag({ path: AXE_PATH });
  }
  const tags = [...WCAG_22_AA_TAGS];
  const result = await page.evaluate(async (runTags) => {
    const axe = (
      window as unknown as {
        axe: {
          run: (context: Document, options: object) => Promise<AxeRunResult>;
        };
      }
    ).axe;
    return axe.run(document, {
      runOnly: { type: "tag", values: runTags },
    });
  }, tags);
  return result.violations
    .filter((v) => v.impact === "serious" || v.impact === "critical")
    .map((v) => ({
      id: v.id,
      impact: v.impact,
      targets: v.nodes.map((n) => JSON.stringify(n.target)),
    }));
}

/** Fails the test when the current page state has serious or critical WCAG 2.2 AA violations. */
export async function expectNoSeriousViolations(page: Page): Promise<void> {
  expect(await seriousViolations(page)).toEqual([]);
}
