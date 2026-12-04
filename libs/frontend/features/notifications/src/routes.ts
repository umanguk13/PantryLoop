import type { Routes } from "@angular/router";
import { provideI18nScope } from "@pantryloop/frontend/core/i18n";
import { NotificationDetailPage } from "./notification-detail-page.ts";
import { NotificationListPage } from "./notification-list-page.ts";

export const routes: Routes = [
  {
    path: "",
    providers: [...provideI18nScope("notifications", "ui")],
    children: [
      { path: "", pathMatch: "full", component: NotificationListPage },
      {
        path: "activity",
        component: NotificationListPage,
        data: { activity: true },
      },
      { path: ":id", component: NotificationDetailPage },
    ],
  },
];
