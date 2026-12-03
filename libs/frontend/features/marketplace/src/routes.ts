import type { Routes } from "@angular/router";
import { provideI18nScope } from "@pantryloop/frontend/core/i18n";
import { MarketplacePage } from "./marketplace-page.ts";

export const routes: Routes = [
  {
    path: "",
    component: MarketplacePage,
    providers: [...provideI18nScope("marketplace", "ui")],
  },
];
