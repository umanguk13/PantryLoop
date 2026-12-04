import { bootstrapApplication } from "@angular/platform-browser";
import { AppComponent } from "./app/app.component.ts";
import { createAppConfig } from "./app/app.config.ts";
import { startApplication } from "./bootstrap/start-application.ts";
// No `.ts` extension on these two imports: `fileReplacements` swaps them per profile, and with
// `rewriteRelativeImportExtensions` TS2876 rejects an extension that resolves to another file.
import { loadDevExtras } from "./dev/load-dev-extras";
import { environment } from "./environments/environment";

if (environment.devToolsEnabled) {
  loadDevExtras();
}

void startApplication({
  bootstrap: bootstrapApplication,
  createConfig: createAppConfig,
  root: AppComponent,
});
