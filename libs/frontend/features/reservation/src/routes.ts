import type { Routes } from "@angular/router";
import { provideI18nScope } from "@pantryloop/frontend/core/i18n";
import { ReservationPage } from "./reservation-page.ts";

export const routes: Routes = [
  {
    path: "",
    component: ReservationPage,
    providers: [...provideI18nScope("reservation", "ui")],
  },
];
