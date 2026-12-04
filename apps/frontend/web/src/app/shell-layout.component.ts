import { ChangeDetectionStrategy, Component, inject } from "@angular/core";
import { ShellComponent } from "@pantryloop/frontend/core/layout";
import { NotificationBellComponent } from "@pantryloop/frontend/features/notifications";
import { RUNTIME_CONFIG } from "../bootstrap/runtime-config.token.ts";
import { SignOutButtonComponent } from "./auth/sign-out-button.component.ts";
import { ErrorNoticeComponent } from "./errors/error-notice.component.ts";
import { ErrorNoticeService } from "./errors/error-notice.service.ts";
import { UpdateNoticeComponent } from "./pwa/update-notice.component.ts";

/**
 * Top-level layout route component (Requirement 6.1). It renders the Shell, and the Shell's router
 * outlet hosts every child route: sign-in, the authenticated area, the not-found page and, in
 * development, the component gallery. The layout route stays active while the user moves between
 * them, so the frame, the skip link and the language selector are not rebuilt on sign-in.
 */
@Component({
  selector: "pl-shell-layout",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ShellComponent,
    NotificationBellComponent,
    ErrorNoticeComponent,
    SignOutButtonComponent,
    UpdateNoticeComponent,
  ],
  template: `
    <pl-shell
      [enabledLocales]="enabledLocales"
      [contentReplaced]="errors.notice() !== null"
    >
      <pl-sign-out-button plShellHeaderActions />
      <div plShellHeaderActions>
        @defer (on immediate) {
          <pl-notification-bell />
        }
      </div>
      <pl-update-notice plShellBanner />
      @if (errors.notice(); as notice) {
        <pl-error-notice
          plShellMainReplacement
          [correlationId]="notice.correlationId"
        />
      }
    </pl-shell>
  `,
})
export class ShellLayoutComponent {
  protected readonly enabledLocales = inject(RUNTIME_CONFIG).enabledLocales;
  /** While a notice is set the Shell shows it in place of the router outlet (Requirement 8.6). */
  protected readonly errors = inject(ErrorNoticeService);
}
