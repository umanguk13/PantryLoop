import type { Routes } from "@angular/router";
import { provideI18nScope } from "@pantryloop/frontend/core/i18n";
import { ImpactDashboardPage } from "./impact-dashboard-page.ts";

export const routes: Routes = [
  {
    path: "",
    providers: [...provideI18nScope("impact", "ui")],
    children: [{ path: "", pathMatch: "full", component: ImpactDashboardPage }],
  },
];
