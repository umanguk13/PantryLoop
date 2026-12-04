import { Injectable, inject } from "@angular/core";
import { API_CLIENT } from "@pantryloop/frontend/core/api";

// No marker at all, yet it fetches user data through the API client.
@Injectable({ providedIn: "root" })
export class UnmarkedFetchService {
  private readonly api = inject(API_CLIENT);
}
