import type { Routes } from "@angular/router";
import { provideI18nScope } from "@pantryloop/frontend/core/i18n";
import { OrganizationApi } from "./organization-api.ts";
import {
  OrganizationDashboardComponent,
  OrganizationInvitationsComponent,
  OrganizationMembersComponent,
  OrganizationProfileComponent,
  OrganizationRegistrationComponent,
  OrganizationWorkspaceComponent,
} from "./organization-pages.ts";
import { OrganizationStore } from "./organization-store.ts";
import { OrganizationServiceAreasComponent } from "./organization-service-areas.ts";
import {
  OrganizationReviewQueueComponent,
  OrganizationVerificationComponent,
  organizationReviewGuard,
  organizationVerificationGuard,
} from "./organization-verification.ts";

export const routes: Routes = [
  {
    path: "",
    component: OrganizationWorkspaceComponent,
    providers: [
      OrganizationApi,
      OrganizationStore,
      ...provideI18nScope("organization", "ui"),
    ],
    children: [
      {
        path: "",
        pathMatch: "full",
        component: OrganizationDashboardComponent,
      },
      { path: "register", component: OrganizationRegistrationComponent },
      { path: "profile", component: OrganizationProfileComponent },
      { path: "members", component: OrganizationMembersComponent },
      { path: "invitations", component: OrganizationInvitationsComponent },
      { path: "service-areas", component: OrganizationServiceAreasComponent },
      {
        path: "verification",
        canMatch: [organizationVerificationGuard],
        component: OrganizationVerificationComponent,
      },
      {
        path: "review",
        canMatch: [organizationReviewGuard],
        component: OrganizationReviewQueueComponent,
      },
    ],
  },
];
