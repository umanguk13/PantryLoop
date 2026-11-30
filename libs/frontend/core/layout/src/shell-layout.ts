import { BREAKPOINTS } from "@pantryloop/frontend/shared/ui";

/**
 * The four Shell layouts (Requirement 7.1) and the Design_Token breakpoint (min-width, px) where each
 * starts. `compact` is everything below `medium`. CSS media queries cannot read custom properties, so
 * the Shell stylesheet repeats these numbers and a test keeps both in step.
 *
 * - compact:  bottom bar navigation
 * - medium:   side rail (icons with short labels)
 * - expanded: side navigation
 * - large:    wide side navigation
 */
export const SHELL_LAYOUT_BREAKPOINTS = {
  medium: BREAKPOINTS.sm,
  expanded: BREAKPOINTS.md,
  large: BREAKPOINTS.lg,
} as const;

export type ShellLayoutName = "compact" | keyof typeof SHELL_LAYOUT_BREAKPOINTS;
