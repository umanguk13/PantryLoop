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
import { POLICY_NOT_CONFIGURED_CODE } from "./notification-api.ts";
import { NotificationStore } from "./notification-store.ts";
import { safeInternalLink } from "./safe-internal-link.ts";

// i18n-used: notifications.title, notifications.categoryLabel, notifications.category.RESERVATIONS, notifications.category.VERIFICATION, notifications.category.FULFILLMENT, notifications.category.SYSTEM, notifications.createdAt, notifications.readAt, notifications.unread, notifications.read, notifications.markRead, notifications.openRelated, notifications.unsafeLink, notifications.retry, notifications.policyNotConfigured, ui.state.loading.label, ui.state.error.supportReference
@Component({
  selector: "pl-notification-detail-page",
  standalone: true,
  imports: [RouterLink, TranslocoPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section
      class="notification-detail"
      [attr.aria-busy]="store.detailLoading()"
    >
      <a routerLink="/notifications">{{ "notifications.title" | transloco }}</a>
      @if (store.detailLoading()) {
        <p role="status">{{ "ui.state.loading.label" | transloco }}</p>
      }
      @if (store.detailError(); as error) {
        <div role="alert">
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
          <button
            type="button"
            [disabled]="store.detailLoading()"
            (click)="retry()"
          >
            {{ "notifications.retry" | transloco }}
          </button>
        </div>
      }
      @if (store.detail(); as item) {
        <article>
          <h2>{{ item.title }}</h2>
          <p>{{ item.body }}</p>
          <dl>
            <dt>{{ "notifications.categoryLabel" | transloco }}</dt>
            <dd>
              {{ "notifications.category." + item.category | transloco }}
            </dd>
            <dt>{{ "notifications.createdAt" | transloco }}</dt>
            <dd>
              <time [attr.datetime]="item.createdAt">{{ item.createdAt }}</time>
            </dd>
            <dt>{{ "notifications.readAt" | transloco }}</dt>
            <dd>
              @if (item.readAt) {
                <time [attr.datetime]="item.readAt">{{ item.readAt }}</time>
              } @else {
                {{ "notifications.unread" | transloco }}
              }
            </dd>
          </dl>
          @if (relatedLink(); as link) {
            <a [routerLink]="link">{{
              "notifications.openRelated" | transloco
            }}</a>
          } @else {
            <p>{{ "notifications.unsafeLink" | transloco }}</p>
          }
          @if (item.readState === "UNREAD") {
            <button
              type="button"
              [disabled]="store.actionPending()"
              (click)="store.markRead(item.id)"
            >
              {{ "notifications.markRead" | transloco }}
            </button>
          } @else {
            <p>{{ "notifications.read" | transloco }}</p>
          }
          @if (store.actionError(); as error) {
            <div role="alert">
              <p>
                {{
                  error.code === policyNotConfiguredCode
                    ? ("notifications.policyNotConfigured" | transloco)
                    : (error.i18nKey | transloco)
                }}
                <code>{{ error.code }}</code>
              </p>
              <button
                type="button"
                [disabled]="store.actionPending()"
                (click)="store.retryAction()"
              >
                {{ "notifications.retry" | transloco }}
              </button>
            </div>
          }
        </article>
      }
    </section>
  `,
  styles: `
    .notification-detail {
      display: grid;
      gap: 1rem;
      max-width: 48rem;
    }
    article {
      border: 1px solid #c8d0ca;
      border-radius: 0.75rem;
      padding: 1.25rem;
    }
    dl {
      display: grid;
      grid-template-columns: minmax(8rem, 1fr) 2fr;
      gap: 0.5rem 1rem;
    }
    dt {
      font-weight: 700;
    }
    dd {
      margin: 0;
      overflow-wrap: anywhere;
    }
    @media (max-width: 35rem) {
      dl {
        grid-template-columns: 1fr;
      }
    }
  `,
})
export class NotificationDetailPage {
  protected readonly store = inject(NotificationStore);
  protected readonly policyNotConfiguredCode = POLICY_NOT_CONFIGURED_CODE;
  private readonly route = inject(ActivatedRoute);
  private readonly params = toSignal(this.route.paramMap, {
    initialValue: this.route.snapshot.paramMap,
  });
  private readonly id = computed(() => this.params().get("id") ?? "");
  protected readonly relatedLink = computed(() => {
    const item = this.store.detail();
    return item === null ? null : safeInternalLink(item.deepLink);
  });

  constructor() {
    effect(() => void this.store.open(this.id()));
  }

  protected retry(): void {
    void this.store.open(this.id());
  }
}
