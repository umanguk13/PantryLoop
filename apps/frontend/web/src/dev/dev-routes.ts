import type { Routes } from "@angular/router";

/** Path of the development-only component gallery (Requirement 35.2). */
export const GALLERY_PATH = "gallery";

/**
 * Development-only routes. Production configurations replace this file with
 * `dev-routes.production.ts` through `fileReplacements`, so the gallery chunk never enters the
 * production module graph (Requirements 35.2, 35.3). Same mechanism as `load-dev-extras.ts`.
 *
 * The gallery needs no session: designers and the axe check open it directly. It carries no data
 * and no private values.
 */
export function developmentRoutes(): Routes {
  return [
    {
      path: GALLERY_PATH,
      loadComponent: () =>
        import("./gallery/gallery.component.ts").then(
          (m) => m.GalleryComponent,
        ),
    },
  ];
}
