import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
} from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import { RouterLink } from "@angular/router";
import { TranslocoPipe } from "@jsverse/transloco";
import { AUTH_ADAPTER } from "@pantryloop/frontend/core/auth";
import { provideI18nScope } from "@pantryloop/frontend/core/i18n";
import { POLICY_NOT_CONFIGURED_CODE } from "./notification-api.ts";
import { NotificationStore } from "./notification-store.ts";

const UNREAD_POLL_INTERVAL_MS = 60_000;

// i18n-used: notifications.title, notifications.unreadCount, notifications.policyNotConfigured, notifications.retry, ui.state.loading.label
@Component({
  selector: "pl-notification-bell",
  standalone: true,
  imports: [RouterLink, TranslocoPipe],
  providers: [...provideI18nScope("notifications", "ui")],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (authenticated()) {
      <div class="notification-bell" [attr.aria-busy]="store.unreadLoading()">
        <a
          data-testid="notification-bell"
          routerLink="/notifications"
          [attr.aria-label]="
            store.unreadCount() === null
              ? ('notifications.title' | transloco)
              : ('notifications.unreadCount'
                | transloco: { count: store.unreadCount()?.total })
          "
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M18 9a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9m-8 12h4" />
          </svg>
          @if (store.unreadCount(); as count) {
            @if (count.total > 0) {
              <span
                class="notification-badge"
                data-testid="notification-badge"
                aria-hidden="true"
                >{{ count.total }}</span
              >
            }
            <span class="notification-visually-hidden">
              {{
                "notifications.unreadCount" | transloco: { count: count.total }
              }}
            </span>
          }
        </a>
        @if (store.unreadLoading() && store.unreadCount() === null) {
          <span role="status" class="notification-visually-hidden">
            {{ "ui.state.loading.label" | transloco }}
          </span>
        }
        @if (store.unreadError(); as error) {
          <div class="notification-bell-error" role="alert">
            <span>{{
              error.code === policyNotConfiguredCode
                ? ("notifications.policyNotConfigured" | transloco)
                : (error.i18nKey | transloco)
            }}</span>
            <button type="button" (click)="store.refreshUnreadCount()">
              {{ "notifications.retry" | transloco }}
            </button>
          </div>
        }
      </div>
    }
  `,
  styles: `
    .notification-bell {
      display: flex;
      align-items: center;
      gap: 0.5rem;
    }
    .notification-bell > a {
      position: relative;
      display: inline-flex;
      padding: 0.5rem;
      color: inherit;
    }
    svg {
      width: 1.5rem;
      height: 1.5rem;
      fill: none;
      stroke: currentColor;
      stroke-width: 1.8;
    }
    .notification-badge {
      position: absolute;
      top: 0;
      right: 0;
      min-width: 1.25rem;
      border-radius: 1rem;
      padding: 0.1rem 0.25rem;
      background: #a52b20;
      color: white;
      text-align: center;
      font-size: 0.75rem;
    }
    .notification-visually-hidden {
      position: absolute;
      width: 1px;
      height: 1px;
      padding: 0;
      margin: -1px;
      overflow: hidden;
      clip: rect(0, 0, 0, 0);
      white-space: nowrap;
      border: 0;
    }
    .notification-bell-error {
      display: flex;
      align-items: center;
      gap: 0.25rem;
      font-size: 0.75rem;
    }
  `,
})
export class NotificationBellComponent {
  protected readonly store = inject(NotificationStore);
  protected readonly policyNotConfiguredCode = POLICY_NOT_CONFIGURED_CODE;
  private readonly context = toSignal(inject(AUTH_ADAPTER).context, {
    initialValue: null,
  });
  protected readonly authenticated = computed(() => this.context() !== null);
  private poller: ReturnType<typeof setInterval> | null = null;

  constructor() {
    effect(() => {
      if (this.authenticated() && this.poller === null) {
        this.poller = setInterval(
          () => void this.store.refreshUnreadCount(),
          UNREAD_POLL_INTERVAL_MS,
        );
      } else if (!this.authenticated() && this.poller !== null) {
        clearInterval(this.poller);
        this.poller = null;
      }
    });
    inject(DestroyRef).onDestroy(() => {
      if (this.poller !== null) clearInterval(this.poller);
    });
  }
}
