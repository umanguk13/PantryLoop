import { Injectable, inject, signal } from "@angular/core";
import { API_CLIENT } from "@pantryloop/frontend/core/api";

/** @holds-session-data but it never registers, so sign-out would leave the profile behind. */
@Injectable({ providedIn: "root" })
export class UnregisteredProfileService {
  private readonly api = inject(API_CLIENT);
  readonly profile = signal<string | null>(null);
}
