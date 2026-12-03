import type { Routes } from "@angular/router";
import { DonationApi } from "./donation-api.ts";
import { DonationPage } from "./donation-page.ts";
import { DonationStore } from "./donation-store.ts";

export const routes: Routes = [
  {
    path: "",
    component: DonationPage,
    providers: [DonationApi, DonationStore],
  },
];
