import { Injectable, inject } from "@angular/core";
import { API_CLIENT } from "@pantryloop/frontend/core/api";
import { sessionScopedSignal } from "@pantryloop/frontend/core/auth";

/** @holds-session-data Registered: the signal resets on sign-out and organization change. */
@Injectable({ providedIn: "root" })
export class RegisteredProfileService {
  private readonly api = inject(API_CLIENT);
  readonly profile = sessionScopedSignal<string | null>(
    null,
    "registered-profile",
  );
}
