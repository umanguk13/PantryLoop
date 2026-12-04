// Auto-update port (Requirement 28.4). PL-001 ships only the disabled implementation, which never
// contacts an update server. PL-014 supplies a real implementation behind the same port.
// Pure module: no Electron, network or filesystem imports.

export type AutoUpdateStatus = "disabled";

export type AutoUpdateCheckResult = {
  readonly status: "disabled";
  readonly reason: "AUTO_UPDATE_DISABLED";
};

export interface AutoUpdatePort {
  /** Whether updates can be checked. Always false for the disabled implementation. */
  readonly enabled: boolean;
  /** Reports the current status without any side effect. */
  getStatus(): AutoUpdateStatus;
  /** Resolves with a disabled result. Never starts a network request. */
  checkForUpdates(): Promise<AutoUpdateCheckResult>;
}

const DISABLED_RESULT: AutoUpdateCheckResult = Object.freeze({
  status: "disabled",
  reason: "AUTO_UPDATE_DISABLED",
});

export function createDisabledAutoUpdater(): AutoUpdatePort {
  return Object.freeze({
    enabled: false,
    getStatus: (): AutoUpdateStatus => "disabled",
    checkForUpdates: (): Promise<AutoUpdateCheckResult> =>
      Promise.resolve(DISABLED_RESULT),
  });
}
