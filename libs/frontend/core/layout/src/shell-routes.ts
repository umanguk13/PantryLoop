import type { Routes } from "@angular/router";
import { HomePageComponent } from "./home-page.component.ts";
import { NotFoundPageComponent } from "./not-found-page.component.ts";

/**
 * Base route table of the Shell (Requirements 6.2, 6.4): the home page at `''` and the not-found page
 * at `**`. Pass the registered feature routes (`registerFeatureRoutes(...)`) as `featureRoutes`.
 * They are placed between the two, so the `**` route stays last and catches every unknown URL.
 * Without feature routes the result is just home and not-found.
 *
 * Both routes carry a `titleKey` that the Shell turns into the document title and heading. They
 * also carry `offlineSafe: true`: they show no server data, so the Shell keeps them while offline.
 * Every other route is treated as server-dependent (Requirement 23.5).
 *
 * i18n-used: shell.homeTitle, shell.notFoundTitle
 */
export function shellBaseRoutes(featureRoutes: Routes = []): Routes {
  return [
    {
      path: "",
      pathMatch: "full",
      component: HomePageComponent,
      data: { titleKey: "shell.homeTitle", offlineSafe: true },
    },
    ...featureRoutes,
    {
      path: "**",
      component: NotFoundPageComponent,
      data: { titleKey: "shell.notFoundTitle", offlineSafe: true },
    },
  ];
}
