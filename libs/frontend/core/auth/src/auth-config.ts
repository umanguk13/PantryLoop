/**
 * `AUTH_CONFIG`: configuration values the `AuthAdapter` reads (Requirement 16.8).
 *
 * The values are provided by the app (task 26 wires the app config). This library supplies no
 * default, so a missing value fails at startup instead of silently using a number nobody chose.
 */
import { InjectionToken } from "@angular/core";

export interface AuthConfig {
  /**
   * Seconds before access-token expiry at which the proactive refresh fires.
   * Must be finite and not negative.
   */
  readonly refreshSafetyMarginSeconds: number;
  /**
   * Seconds to wait before retrying a proactive refresh that failed for a transient reason
   * (network or gateway outage) while the access token is still valid. Must be greater than 0.
   */
  readonly refreshRetryDelaySeconds: number;
}

export const AUTH_CONFIG = new InjectionToken<AuthConfig>("AUTH_CONFIG");

/** Throws when a value is unusable. Called once when the adapter is constructed. */
export function assertValidAuthConfig(config: AuthConfig): void {
  const {
    refreshSafetyMarginSeconds: margin,
    refreshRetryDelaySeconds: retry,
  } = config;
  if (!Number.isFinite(margin) || margin < 0) {
    throw new RangeError(
      "AUTH_CONFIG.refreshSafetyMarginSeconds must be a finite number >= 0.",
    );
  }
  if (!Number.isFinite(retry) || retry <= 0) {
    throw new RangeError(
      "AUTH_CONFIG.refreshRetryDelaySeconds must be a finite number > 0.",
    );
  }
}
