import { DestroyRef, Injectable, effect, inject, signal } from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import { normalizeNonEnvelopeFailure } from "@pantryloop/frontend/core/api";
import {
  AUTH_ADAPTER,
  registerSessionScoped,
} from "@pantryloop/frontend/core/auth";
import { isApiError, type ApiError } from "@pantryloop/frontend/shared/models";
import {
  type NotificationCategory,
  type NotificationItem,
  type NotificationReadState,
  type NotificationUnreadCount,
  NotificationApi,
} from "./notification-api.ts";

// @holds-session-data: clears organization-scoped notification state and aborts/invalidate requests on session changes
@Injectable({ providedIn: "root" })
export class NotificationStore {
  private readonly api = inject(NotificationApi);
  private readonly context = toSignal(inject(AUTH_ADAPTER).context, {
    initialValue: null,
  });

  readonly items = signal<readonly NotificationItem[]>([]);
  readonly detail = signal<NotificationItem | null>(null);
  readonly unreadCount = signal<NotificationUnreadCount | null>(null);
  readonly unreadLoading = signal(false);
  readonly unreadError = signal<ApiError | null>(null);
  readonly readState = signal<NotificationReadState | null>(null);
  readonly category = signal<NotificationCategory | null>(null);
  readonly activity = signal(false);
  readonly nextCursor = signal<string | null>(null);
  readonly loaded = signal(false);
  readonly loading = signal(false);
  readonly detailLoading = signal(false);
  readonly actionPending = signal(false);
  readonly error = signal<ApiError | null>(null);
  readonly detailError = signal<ApiError | null>(null);
  readonly actionError = signal<ApiError | null>(null);
  readonly markedCount = signal<number | null>(null);

  private controller = new AbortController();
  private epoch = 0;
  private sequence = 0;
  private countSequence = 0;
  private detailSequence = 0;
  private lastAction:
    | { readonly kind: "read"; readonly id: string }
    | { readonly kind: "all" }
    | null = null;
  private activeView:
    | { readonly kind: "list"; readonly activity: boolean }
    | { readonly kind: "detail"; readonly id: string }
    | null = null;
  private contextKey: string | null | undefined;

  constructor() {
    registerSessionScoped("notifications.workspace", () => this.clear());
    inject(DestroyRef).onDestroy(() => this.clear());
    effect(() => {
      const currentContext = this.context();
      const contextKey =
        currentContext === null
          ? null
          : `${currentContext.userId}:${currentContext.activeOrganizationId ?? ""}`;
      if (contextKey === this.contextKey) return;
      this.contextKey = contextKey;
      this.clear();
      if (currentContext !== null) {
        const view = this.activeView;
        if (view?.kind === "list") void this.load(view.activity);
        else {
          void this.refreshUnreadCount();
          if (view?.kind === "detail") void this.open(view.id);
        }
      }
    });
  }

  private clear(): void {
    this.epoch++;
    this.sequence++;
    this.countSequence++;
    this.detailSequence++;
    this.controller.abort();
    this.controller = new AbortController();
    this.items.set([]);
    this.detail.set(null);
    this.unreadCount.set(null);
    this.unreadLoading.set(false);
    this.unreadError.set(null);
    this.nextCursor.set(null);
    this.loaded.set(false);
    this.loading.set(false);
    this.detailLoading.set(false);
    this.actionPending.set(false);
    this.error.set(null);
    this.detailError.set(null);
    this.actionError.set(null);
    this.markedCount.set(null);
    this.readState.set(null);
    this.category.set(null);
    this.lastAction = null;
  }

  private fail(error: unknown): ApiError {
    return isApiError(error)
      ? error
      : normalizeNonEnvelopeFailure({ kind: "contract" });
  }

  async load(
    activity = this.activity(),
    cursor: string | null = null,
  ): Promise<void> {
    this.activeView = { kind: "list", activity };
    this.activity.set(activity);
    const epoch = this.epoch;
    const sequence = ++this.sequence;
    const countSequence = ++this.countSequence;
    this.loading.set(true);
    if (cursor === null) {
      this.loaded.set(false);
      this.items.set([]);
      this.nextCursor.set(null);
    }
    this.error.set(null);
    this.markedCount.set(null);
    this.unreadLoading.set(true);
    this.unreadError.set(null);
    const countRequest = this.api.unreadCount(this.controller.signal);
    void this.applyUnreadCount(countRequest, epoch, countSequence);
    try {
      const page = await this.api.list(
        activity,
        {
          cursor,
          readState: this.readState(),
          category: this.category(),
        },
        this.controller.signal,
      );
      if (epoch !== this.epoch || sequence !== this.sequence) return;
      this.items.set(
        cursor === null ? page.items : [...this.items(), ...page.items],
      );
      this.nextCursor.set(page.nextCursor);
      this.loaded.set(true);
    } catch (error) {
      if (epoch === this.epoch && sequence === this.sequence)
        this.error.set(this.fail(error));
    } finally {
      if (epoch === this.epoch && sequence === this.sequence)
        this.loading.set(false);
    }
  }

  async refreshUnreadCount(): Promise<void> {
    if (this.context() === null) return;
    const epoch = this.epoch;
    const sequence = ++this.countSequence;
    this.unreadLoading.set(true);
    this.unreadError.set(null);
    await this.applyUnreadCount(
      this.api.unreadCount(this.controller.signal),
      epoch,
      sequence,
    );
  }

  private async applyUnreadCount(
    request: ReturnType<NotificationApi["unreadCount"]>,
    epoch: number,
    sequence: number,
  ): Promise<void> {
    try {
      const count = await request;
      if (epoch === this.epoch && sequence === this.countSequence)
        this.unreadCount.set(count);
    } catch (error) {
      if (epoch === this.epoch && sequence === this.countSequence)
        this.unreadError.set(this.fail(error));
    } finally {
      if (epoch === this.epoch && sequence === this.countSequence)
        this.unreadLoading.set(false);
    }
  }

  setFilters(
    readState: NotificationReadState | null,
    category: NotificationCategory | null,
  ): void {
    this.readState.set(readState);
    this.category.set(category);
    void this.load(this.activity());
  }

  async open(id: string): Promise<void> {
    this.activeView = { kind: "detail", id };
    const epoch = this.epoch;
    const detailSequence = ++this.detailSequence;
    this.detail.set(null);
    this.detailError.set(null);
    this.actionError.set(null);
    this.detailLoading.set(true);
    try {
      const result = await this.api.read(id, this.controller.signal);
      if (epoch === this.epoch && detailSequence === this.detailSequence)
        this.detail.set(result);
    } catch (error) {
      if (epoch === this.epoch && detailSequence === this.detailSequence)
        this.detailError.set(this.fail(error));
    } finally {
      if (epoch === this.epoch && detailSequence === this.detailSequence)
        this.detailLoading.set(false);
    }
  }

  async markRead(id: string): Promise<void> {
    if (this.actionPending()) return;
    const epoch = this.epoch;
    this.lastAction = { kind: "read", id };
    this.actionPending.set(true);
    this.actionError.set(null);
    this.markedCount.set(null);
    try {
      const updated = await this.api.markRead(id, this.controller.signal);
      if (epoch !== this.epoch) return;
      this.lastAction = null;
      if (this.readState() === "UNREAD") {
        this.items.update((items) =>
          items.filter((item) => item.id !== updated.id),
        );
      } else {
        this.items.update((items) =>
          items.map((item) => (item.id === updated.id ? updated : item)),
        );
      }
      if (this.detail()?.id === updated.id) this.detail.set(updated);
      await this.refreshUnreadCount();
    } catch (error) {
      if (epoch === this.epoch) this.actionError.set(this.fail(error));
    } finally {
      if (epoch === this.epoch) this.actionPending.set(false);
    }
  }

  async markAllRead(): Promise<void> {
    if (this.actionPending()) return;
    const epoch = this.epoch;
    this.lastAction = { kind: "all" };
    this.actionPending.set(true);
    this.actionError.set(null);
    this.markedCount.set(null);
    try {
      const result = await this.api.markAllRead(
        this.category(),
        this.controller.signal,
      );
      if (epoch !== this.epoch) return;
      this.lastAction = null;
      await this.load(this.activity());
      if (epoch === this.epoch) this.markedCount.set(result.updatedCount);
    } catch (error) {
      if (epoch === this.epoch) this.actionError.set(this.fail(error));
    } finally {
      if (epoch === this.epoch) this.actionPending.set(false);
    }
  }

  async retryAction(): Promise<void> {
    const action = this.lastAction;
    if (action?.kind === "read") await this.markRead(action.id);
    else if (action?.kind === "all") await this.markAllRead();
  }
}
