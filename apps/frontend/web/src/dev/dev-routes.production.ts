import type { Routes } from "@angular/router";

/** Path of the development-only component gallery. Kept so both variants export the same names. */
export const GALLERY_PATH = "gallery";

/** Production replacement for `dev-routes.ts`: no development routes (Requirement 35.3). */
export function developmentRoutes(): Routes {
  return [];
}
