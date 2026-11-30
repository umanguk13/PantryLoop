/**
 * axe-core test helper (Requirement 30.2).
 *
 * jsdom computes no layout or paint, so axe cannot evaluate `color-contrast`. That rule is
 * disabled by default here and is covered by the token contrast test and the browser E2E suite.
 */
import axe from "axe-core";

export interface AxeViolationSummary {
  readonly id: string;
  readonly impact: string | null;
  readonly help: string;
  /** CSS selectors of the offending nodes. */
  readonly targets: readonly string[];
}

export interface AxeCheckOptions {
  /** Rule ids to turn off in addition to the defaults. */
  readonly disabledRules?: readonly string[];
  /** Rule ids to leave enabled that are disabled by default (for browser-backed runs). */
  readonly enabledRules?: readonly string[];
}

const DEFAULT_DISABLED_RULES: readonly string[] = ["color-contrast"];

export async function runAxe(
  root: Element | Document,
  options: AxeCheckOptions = {},
): Promise<readonly AxeViolationSummary[]> {
  const enabled = new Set(options.enabledRules ?? []);
  const disabled = [
    ...DEFAULT_DISABLED_RULES,
    ...(options.disabledRules ?? []),
  ].filter((id) => !enabled.has(id));
  const rules: Record<string, { enabled: boolean }> = {};
  for (const id of disabled) rules[id] = { enabled: false };
  const results = await axe.run(root, { rules });
  return results.violations.map((violation) => ({
    id: violation.id,
    impact: violation.impact ?? null,
    help: violation.help,
    targets: violation.nodes.map((node) => node.target.map(String).join(" ")),
  }));
}

/** Throws with a readable list of violations when axe finds any. */
export async function expectNoAxeViolations(
  root: Element | Document,
  options: AxeCheckOptions = {},
): Promise<void> {
  const violations = await runAxe(root, options);
  if (violations.length === 0) return;
  const lines = violations.map(
    (v) =>
      `- ${v.id} (${v.impact ?? "n/a"}): ${v.help}\n    ${v.targets.join("\n    ")}`,
  );
  throw new Error(
    `axe found ${violations.length} accessibility violation(s):\n${lines.join("\n")}`,
  );
}
