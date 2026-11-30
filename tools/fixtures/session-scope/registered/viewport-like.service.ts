import { Injectable, inject, signal } from "@angular/core";
import { API_CLIENT } from "@pantryloop/frontend/core/api";

/** A service that holds no user data and says so. */
// @no-session-data pure UI state
@Injectable({ providedIn: "root" })
export class ViewportLikeService {
  readonly width = signal(0);
}
