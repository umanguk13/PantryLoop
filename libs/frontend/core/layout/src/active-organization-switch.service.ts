import { Injectable, inject } from "@angular/core";
import { Router } from "@angular/router";
import { firstValueFrom } from "rxjs";
import { SHELL_SESSION } from "./shell-session.ts";

/** Where a successful switch lands. The route state carries no organization id (Requirement 7.4). */
export const ORGANIZATION_SWITCH_HOME_PATH = "/";

/** i18n key (scope `shell`) for a switch that did not happen. */
export const ORGANIZATION_SWITCH_FAILED_KEY = "shell.organizationSwitchFailed";

export type OrganizationSwitchResult =
  /** The switch happened and the user was sent home. */
  | { readonly status: "switched" }
  /** The organization is already active. Nothing was cleared, fetched or navigated. */
  | { readonly status: "unchanged" }
  /** Another switch is running. This call did nothing. */
  | { readonly status: "inProgress" }
  /** The switch did not happen. `code` is the adapter's stable code. No navigation. */
  | {
      readonly status: "failed";
      readonly code: string;
      readonly messageKey: string;
    };

/**
 * The active-organization switch flow (Requirements 7.4, 12.3).
 *
 * The adapter behind `SHELL_SESSION` clears Session_Scoped_State (through the `SessionScope`
 * registry), posts the switch and re-reads the context. This service adds the Shell behavior:
 * single-flight, no-op for the already-active organization, navigate home on success and a typed
 * failure with an i18n key otherwise. It carries no organization id in the URL or router state.
 */
// @no-session-data: only a single-flight flag; the adapter clears session state on switch
@Injectable({ providedIn: "root" })
export class ActiveOrganizationSwitchService {
  private readonly session = inject(SHELL_SESSION);
  private readonly router = inject(Router);
  private inFlight = false;

  async switchTo(organizationId: string): Promise<OrganizationSwitchResult> {
    if (this.inFlight) return { status: "inProgress" };
    this.inFlight = true;
    try {
      const active = await firstValueFrom(this.session.activeOrganization);
      if (active?.organizationId === organizationId) {
        return { status: "unchanged" };
      }
      const result = await this.session.switchOrganization(organizationId);
      if (!result.ok) {
        return {
          status: "failed",
          code: result.code,
          // i18n-used: shell.organizationSwitchFailed
          messageKey: ORGANIZATION_SWITCH_FAILED_KEY,
        };
      }
      await this.router.navigateByUrl(ORGANIZATION_SWITCH_HOME_PATH, {
        replaceUrl: true,
      });
      return { status: "switched" };
    } catch {
      return {
        status: "failed",
        code: "SWITCH_FAILED",
        messageKey: ORGANIZATION_SWITCH_FAILED_KEY,
      };
    } finally {
      this.inFlight = false;
    }
  }
}
