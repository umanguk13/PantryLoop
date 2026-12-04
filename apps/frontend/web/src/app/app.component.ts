import { ChangeDetectionStrategy, Component } from "@angular/core";
import { RouterOutlet } from "@angular/router";

/**
 * Root component. It only hosts the router outlet. The Shell is the top-level layout route
 * (`ShellLayoutComponent`, see `app.routes.ts`).
 */
@Component({
  selector: "pl-app",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterOutlet],
  template: `<router-outlet />`,
})
export class AppComponent {}
