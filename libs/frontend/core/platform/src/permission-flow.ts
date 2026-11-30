/**
 * UI-agnostic permission flow (task 40.5, Requirement 25.7).
 *
 * The flow decides when to explain, when to let the operating system prompt, and when to send the
 * user to application settings. It owns no UI: a component supplies `PermissionFlowUi` and renders
 * the dialogs. The OS prompt is never shown before `showRationale` resolves `true`.
 */
import type {
  PermissionName,
  PermissionsPort,
  UnavailableReason,
} from "./ports.ts";

export interface PermissionFlowUi {
  /** Explains why the permission is needed. Resolves `true` when the user agrees to continue. */
  showRationale(name: PermissionName): Promise<boolean>;
  /**
   * Called when the OS will no longer prompt. Resolves `true` when the user wants to open
   * application settings.
   */
  offerSettings(name: PermissionName): Promise<boolean>;
}

export type PermissionFlowOutcome =
  | { readonly kind: "granted" }
  /** The user declined the rationale, so the OS prompt was not shown. */
  | { readonly kind: "rationale-declined" }
  /** The OS prompt was shown and refused. A later attempt may prompt again. */
  | { readonly kind: "denied" }
  /** The OS will not prompt again. `settingsOpened` is true when the settings route succeeded. */
  | { readonly kind: "permanently-denied"; readonly settingsOpened: boolean }
  | { readonly kind: "unavailable"; readonly reason: UnavailableReason };

export async function runPermissionFlow(
  port: PermissionsPort,
  name: PermissionName,
  ui: PermissionFlowUi,
): Promise<PermissionFlowOutcome> {
  const current = await port.check(name);
  if (current.status === "unavailable") {
    return { kind: "unavailable", reason: current.reason };
  }
  if (current.value === "granted") return { kind: "granted" };
  if (current.value === "permanently-denied") {
    return settingsStep(port, name, ui);
  }

  if (!(await ui.showRationale(name))) return { kind: "rationale-declined" };

  const requested = await port.request(name);
  if (requested.status === "unavailable") {
    return { kind: "unavailable", reason: requested.reason };
  }
  if (requested.value === "granted") return { kind: "granted" };
  if (requested.value === "permanently-denied") {
    return settingsStep(port, name, ui);
  }
  return { kind: "denied" };
}

async function settingsStep(
  port: PermissionsPort,
  name: PermissionName,
  ui: PermissionFlowUi,
): Promise<PermissionFlowOutcome> {
  if (!(await ui.offerSettings(name))) {
    return { kind: "permanently-denied", settingsOpened: false };
  }
  const opened = await port.openSettings();
  return {
    kind: "permanently-denied",
    settingsOpened: opened.status === "ok",
  };
}
