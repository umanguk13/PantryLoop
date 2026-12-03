import type { Routes } from "@angular/router";
import { provideI18nScope } from "@pantryloop/frontend/core/i18n";
import { FulfillmentPage } from "./fulfillment-page.ts";

export const routes: Routes = [
  {
    path: "",
    component: FulfillmentPage,
    providers: [...provideI18nScope("fulfillment", "ui")],
  },
];
