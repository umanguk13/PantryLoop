import { InjectionToken } from "@angular/core";
import type { Observable } from "rxjs";
import type {
  Membership,
  RequestContext,
} from "@pantryloop/frontend/shared/models";

/**
 * Read-only view of the session that the Shell needs. `core/layout` may not import `core/auth`,
 * so the app composition root binds this port to the `AUTH_ADAPTER`, which has the same shape:
 * `{ provide: SHELL_SESSION, useExisting: AUTH_ADAPTER }`.
 *
 * The Shell only uses it to filter the navigation. That is a convenience and never authorization
 * (Requirements 6.7, 17.7).
 */
export interface ShellSession {
  /** The current `/me` context, or `null` without a session. The active organization id is `activeOrganizationId`. */
  readonly context: Observable<RequestContext | null>;
  /** The active membership, or `null`. Used by the organization switcher (task 25.7). */
  readonly activeOrganization: Observable<Membership | null>;
  /**
   * Switches the active organization. Structural twin of `AuthAdapter.switchOrganization`: the adapter
   * clears Session_Scoped_State before it posts the switch and re-reads the context, and it fails
   * closed (`ok: false` with a stable `code`) for an organization that is not in the context.
   */
  switchOrganization(organizationId: string): Promise<ShellOperationResult>;
}

/** Structural twin of `AuthOperationResult`. `code` is a stable code, never a server message. */
export type ShellOperationResult =
  { readonly ok: true } | { readonly ok: false; readonly code: string };

export const SHELL_SESSION = new InjectionToken<ShellSession>("SHELL_SESSION");
