import type { Routes } from "@angular/router";
import { provideI18nScope } from "@pantryloop/frontend/core/i18n";
import { AiAssistancePage } from "./ai-assistance-page.ts";

export const routes: Routes = [
  {
    path: "",
    component: AiAssistancePage,
    providers: [...provideI18nScope("ai-assistance", "ui")],
  },
];
