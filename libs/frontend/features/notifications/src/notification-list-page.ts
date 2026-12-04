import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
} from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import { ActivatedRoute, RouterLink } from "@angular/router";
import { TranslocoPipe } from "@jsverse/transloco";
import {
  NOTIFICATION_CATEGORIES,
  POLICY_NOT_CONFIGURED_CODE,
} from "./notification-api.ts";
import { NotificationStore } from "./notification-store.ts";

// i18n-used: notifications.title, notifications.activityTitle, notifications.activity, notifications.inbox, notifications.unreadCount, notifications.readState, notifications.allReadStates, notifications.unread, notifications.read, notifications.category, notifications.categoryLabel, notifications.allCategories, notifications.category.RESERVATIONS, notifications.category.VERIFICATION, notifications.category.FULFILLMENT, notifications.category.SYSTEM, notifications.markAllRead, notifications.markRead, notifications.openNotification, notifications.emptyInbox, notifications.emptyActivity, notifications.loading, notifications.retry, notifications.nextPage, notifications.policyNotConfigured, ui.state.loading.label, ui.state.error.supportReference
@Component({
  selector: "pl-notification-list-page",
  standalone: true,
  imports: [RouterLink, TranslocoPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="notification-page" [attr.aria-busy]="store.loading()">
      <header class="notification-heading">
        <div>
          <h2>
            {{
              (isActivity()
                ? "notifications.activityTitle"
                : "notifications.title"
              ) | transloco
            }}
          </h2>
          @if (store.unreadCount(); as count) {
            <p>
              {{
                "notifications.unreadCount" | transloco: { count: count.total }
              }}
            </p>
          }
        </div>
        <a
          class="notification-bell"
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
              <span class="notification-badge">{{ count.total }}</span>
            }
          }
        </a>
      </header>

      <nav
        class="notification-tabs"
        [attr.aria-label]="'notifications.title' | transloco"
      >
        <a
          routerLink="/notifications"
          [attr.aria-current]="isActivity() ? null : 'page'"
          >{{ "notifications.inbox" | transloco }}</a
        >
        <a
          routerLink="/notifications/activity"
          [attr.aria-current]="isActivity() ? 'page' : null"
          >{{ "notifications.activity" | transloco }}</a
        >
      </nav>

      @if (store.error(); as error) {
        <div class="notification-error" role="alert">
          <p>
            {{
              error.code === policyNotConfiguredCode
                ? ("notifications.policyNotConfigured" | transloco)
                : (error.i18nKey | transloco)
            }}
          </p>
          <code>{{ error.code }}</code>
          @if (error.correlationId) {
            <p>
              {{ "ui.state.error.supportReference" | transloco }}:
              {{ error.correlationId }}
            </p>
          }
          <button type="button" (click)="retry()">
            {{ "notifications.retry" | transloco }}
          </button>
        </div>
      }

      <div class="notification-filters">
        <label>
          {{ "notifications.readState" | transloco }}
          <select
            [value]="store.readState() ?? ''"
            [disabled]="store.loading()"
            (change)="changeReadState($event)"
          >
            <option value="">
              {{ "notifications.allReadStates" | transloco }}
            </option>
            <option value="UNREAD">
              {{ "notifications.unread" | transloco }}
            </option>
            <option value="READ">{{ "notifications.read" | transloco }}</option>
          </select>
        </label>
        <label>
          {{ "notifications.category" | transloco }}
          <select
            [value]="store.category() ?? ''"
            [disabled]="store.loading()"
            (change)="changeCategory($event)"
          >
            <option value="">
              {{ "notifications.allCategories" | transloco }}
            </option>
            @for (category of categories; track category) {
              <option [value]="category">
                {{ "notifications.category." + category | transloco }}
              </option>
            }
          </select>
        </label>
        @if (!isActivity()) {
          <button
            type="button"
            [disabled]="
              store.actionPending() ||
              store.unreadCount() === null ||
              store.unreadCount()?.total === 0
            "
            (click)="store.markAllRead()"
          >
            {{ "notifications.markAllRead" | transloco }}
          </button>
        }
      </div>

      @if (store.actionError(); as error) {
        <div class="notification-error" role="alert">
          <p>
            {{
              error.code === policyNotConfiguredCode
                ? ("notifications.policyNotConfigured" | transloco)
                : (error.i18nKey | transloco)
            }}
          </p>
          <code>{{ error.code }}</code>
          <button
            type="button"
            [disabled]="store.actionPending()"
            (click)="store.retryAction()"
          >
            {{ "notifications.retry" | transloco }}
          </button>
        </div>
      }
      @if (store.markedCount() !== null) {
        <p role="status">
          {{
            "notifications.markedCount"
              | transloco: { count: store.markedCount() }
          }}
        </p>
      }
      @if (store.loading() && !store.loaded()) {
        <p role="status">{{ "ui.state.loading.label" | transloco }}</p>
      }
      @if (store.loaded() && store.items().length === 0) {
        <p class="notification-empty">
          {{
            (isActivity()
              ? "notifications.emptyActivity"
              : "notifications.emptyInbox"
            ) | transloco
          }}
        </p>
      }

      <ul class="notification-list">
        @for (item of store.items(); track item.id) {
          <li [class.notification-unread]="item.readState === 'UNREAD'">
            <div class="notification-item-heading">
              <a [routerLink]="['/notifications', item.id]">{{ item.title }}</a>
              @if (item.readState === "UNREAD") {
                <span class="notification-state">{{
                  "notifications.unread" | transloco
                }}</span>
              } @else {
                <span class="notification-state">{{
                  "notifications.read" | transloco
                }}</span>
              }
            </div>
            <p>{{ item.body }}</p>
            <div class="notification-item-meta">
              <span>
                {{ "notifications.categoryLabel" | transloco }}:
                {{ "notifications.category." + item.category | transloco }}
              </span>
              <time [attr.datetime]="item.createdAt">{{ item.createdAt }}</time>
            </div>
            <div class="notification-item-actions">
              <a [routerLink]="['/notifications', item.id]">
                {{ "notifications.openNotification" | transloco }}
              </a>
              @if (item.readState === "UNREAD") {
                <button
                  type="button"
                  [disabled]="store.actionPending()"
                  (click)="store.markRead(item.id)"
                >
                  {{ "notifications.markRead" | transloco }}
                </button>
              }
            </div>
          </li>
        }
      </ul>

      @if (store.nextCursor(); as cursor) {
        <button
          class="notification-next"
          type="button"
          [disabled]="store.loading()"
          (click)="store.load(isActivity(), cursor)"
        >
          {{ "notifications.nextPage" | transloco }}
        </button>
      }
    </section>
  `,
  styles: `
    .notification-page {
      display: grid;
      gap: 1.25rem;
      max-width: 62rem;
    }
    .notification-heading,
    .notification-item-heading,
    .notification-item-meta,
    .notification-item-actions,
    .notification-filters,
    .notification-tabs {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 1rem;
    }
    .notification-heading h2 {
      margin: 0;
    }
    .notification-heading p {
      margin: 0.25rem 0 0;
    }
    .notification-bell {
      position: relative;
      display: inline-flex;
      padding: 0.65rem;
      color: inherit;
    }
    .notification-bell svg {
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
    .notification-tabs {
      justify-content: flex-start;
      border-bottom: 1px solid #c8d0ca;
    }
    .notification-tabs a {
      padding: 0.5rem 0.75rem;
    }
    .notification-tabs [aria-current="page"] {
      border-bottom: 0.2rem solid #1e6a4b;
      font-weight: 700;
    }
    .notification-filters {
      flex-wrap: wrap;
      justify-content: flex-start;
    }
    .notification-filters label {
      display: grid;
      gap: 0.3rem;
    }
    .notification-filters select,
    button {
      min-height: 2.5rem;
    }
    .notification-error {
      border-inline-start: 0.25rem solid #a52b20;
      padding: 0.5rem 1rem;
      background: #fff3f1;
    }
    .notification-list {
      display: grid;
      gap: 0.75rem;
      padding: 0;
      list-style: none;
    }
    .notification-list li {
      border: 1px solid #c8d0ca;
      border-radius: 0.75rem;
      padding: 1rem;
    }
    .notification-list li.notification-unread {
      border-inline-start: 0.35rem solid #1e6a4b;
    }
    .notification-item-heading a {
      font-weight: 700;
    }
    .notification-state {
      white-space: nowrap;
      font-size: 0.875rem;
    }
    .notification-item-meta {
      flex-wrap: wrap;
      justify-content: flex-start;
      color: #48564e;
      font-size: 0.875rem;
    }
    .notification-item-actions {
      justify-content: flex-start;
      margin-top: 0.75rem;
    }
    .notification-next {
      justify-self: start;
    }
    @media (max-width: 40rem) {
      .notification-heading {
        align-items: flex-start;
      }
      .notification-filters {
        align-items: stretch;
        flex-direction: column;
      }
      .notification-filters label,
      .notification-filters select {
        width: 100%;
      }
      .notification-item-heading {
        align-items: flex-start;
        flex-direction: column;
      }
      .notification-item-actions {
        align-items: flex-start;
        flex-direction: column;
      }
    }
  `,
})
export class NotificationListPage {
  protected readonly store = inject(NotificationStore);
  protected readonly policyNotConfiguredCode = POLICY_NOT_CONFIGURED_CODE;
  protected readonly categories = NOTIFICATION_CATEGORIES;
  private readonly route = inject(ActivatedRoute);
  private readonly routeData = toSignal(this.route.data, {
    initialValue: this.route.snapshot.data,
  });
  protected readonly isActivity = computed(
    () => this.routeData()["activity"] === true,
  );

  constructor() {
    effect(() => void this.store.load(this.isActivity()));
  }

  protected changeReadState(event: Event): void {
    const value = (event.target as HTMLSelectElement).value;
    this.store.setFilters(
      value === "UNREAD" || value === "READ" ? value : null,
      this.store.category(),
    );
  }

  protected changeCategory(event: Event): void {
    const value = (event.target as HTMLSelectElement).value;
    this.store.setFilters(
      this.store.readState(),
      this.categories.find((category) => category === value) ?? null,
    );
  }

  protected retry(): void {
    void this.store.load(this.isActivity());
  }
}
