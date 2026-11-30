/** Canonical prefix of every Design_Token custom property. */
export const TOKEN_PREFIX = "--pl-";

/**
 * Breakpoint min-widths in px. Custom properties cannot appear in @media conditions, so code that
 * needs a breakpoint reads these. A test keeps them equal to the --pl-breakpoint-* tokens.
 */
export const BREAKPOINTS = {
  sm: 600,
  md: 900,
  lg: 1200,
  xl: 1536,
} as const;

export type BreakpointName = keyof typeof BREAKPOINTS;

/** Returns `var(--pl-<name>)` for use in inline style bindings. */
export function token(name: string): string {
  return `var(${TOKEN_PREFIX}${name})`;
}
