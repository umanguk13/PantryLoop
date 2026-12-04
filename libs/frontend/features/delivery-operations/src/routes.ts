import type { Routes } from "@angular/router";
import { provideI18nScope } from "@pantryloop/frontend/core/i18n";
import { DeliveryOperationsPage } from "./delivery-operations-page.ts";

export const routes: Routes = [
  {
    path: "",
    component: DeliveryOperationsPage,
    providers: [...provideI18nScope("delivery-operations", "ui")],
  },
];
