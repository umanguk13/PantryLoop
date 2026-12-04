import { Pipe, signal } from "@angular/core";
import { getTestBed, TestBed } from "@angular/core/testing";
import {
  BrowserTestingModule,
  platformBrowserTesting,
} from "@angular/platform-browser/testing";
import { provideRouter } from "@angular/router";
import { RouterTestingHarness } from "@angular/router/testing";
import { TranslocoPipe } from "@jsverse/transloco";
import type { ApiError } from "@pantryloop/frontend/shared/models";
import { expectNoAxeViolations } from "@pantryloop/frontend/shared/testing";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { NotificationDetailPage } from "./notification-detail-page.ts";
import { NotificationListPage } from "./notification-list-page.ts";
import { NotificationStore } from "./notification-store.ts";

const NOTIFICATION_ID = "22222222-2222-4222-8222-222222222222";
const syntheticItem = {
  id: NOTIFICATION_ID,
  notificationType: "RESERVATION_ACCEPTED",
  category: "RESERVATIONS" as const,
  title: "Synthetic reservation update",
  body: "A synthetic reservation was accepted.",
  deepLink: "/reservations",
  readState: "UNREAD" as const,
  readAt: null,
  createdAt: "2030-01-01T10:00:00Z",
};
const syntheticError: ApiError = {
  kind: "upstreamUnavailable",
  code: "SYNTHETIC_FAILURE",
  status: 503,
  correlationId: "synthetic-correlation",
  retryable: true,
  i18nKey: "ui.state.error.title",
};

const labels: Readonly<Record<string, string>> = {
  "notifications.title": "Notifications",
  "notifications.activityTitle": "Activity",
  "notifications.activity": "Activity",
  "notifications.inbox": "Inbox",
  "notifications.unreadCount": "Unread notifications: {{count}}",
  "notifications.readState": "Read state",
  "notifications.allReadStates": "All",
  "notifications.unread": "Unread",
  "notifications.read": "Read",
  "notifications.category": "Category",
  "notifications.categoryLabel": "Category",
  "notifications.allCategories": "All categories",
  "notifications.category.RESERVATIONS": "Reservations",
  "notifications.category.VERIFICATION": "Verification",
  "notifications.category.FULFILLMENT": "Fulfillment",
  "notifications.category.SYSTEM": "System",
  "notifications.markAllRead": "Mark all read",
  "notifications.markRead": "Mark read",
  "notifications.openNotification": "Open notification",
  "notifications.emptyInbox": "No notifications",
  "notifications.emptyActivity": "No activity",
  "notifications.retry": "Retry",
  "notifications.policyNotConfigured": "Policy is not configured",
  "notifications.createdAt": "Created",
  "notifications.readAt": "Read at",
  "notifications.openRelated": "Open related page",
  "notifications.unsafeLink": "Related page unavailable",
  "notifications.nextPage": "Next page",
  "ui.state.loading.label": "Loading",
  "ui.state.error.title": "Something went wrong",
  "ui.state.error.supportReference": "Support reference",
};

@Pipe({ name: "transloco", standalone: true })
class SyntheticTranslocoPipe {
  transform(key: string, params?: { count?: number }): string {
    return (labels[key] ?? key).replace("{{count}}", `${params?.count ?? ""}`);
  }
}

beforeAll(() =>
  getTestBed().initTestEnvironment(
    BrowserTestingModule,
    platformBrowserTesting(),
  ),
);
afterEach(() => TestBed.resetTestingModule());

function createStore() {
  return {
    items: signal<readonly (typeof syntheticItem)[]>([]),
    detail: signal<typeof syntheticItem | null>(null),
    unreadCount: signal({
      total: 1,
      byCategory: {
        RESERVATIONS: 1,
        VERIFICATION: 0,
        FULFILLMENT: 0,
        SYSTEM: 0,
      },
    }),
    readState: signal<"UNREAD" | "READ" | null>(null),
    category: signal<"RESERVATIONS" | null>(null),
    nextCursor: signal<string | null>(null),
    loaded: signal(false),
    loading: signal(true),
    detailLoading: signal(true),
    actionPending: signal(false),
    error: signal<ApiError | null>(null),
    detailError: signal<ApiError | null>(null),
    actionError: signal<ApiError | null>(null),
    markedCount: signal<number | null>(null),
    load: vi.fn().mockResolvedValue(undefined),
    open: vi.fn().mockResolvedValue(undefined),
    setFilters: vi.fn(),
    markRead: vi.fn().mockResolvedValue(undefined),
    markAllRead: vi.fn().mockResolvedValue(undefined),
    retryAction: vi.fn().mockResolvedValue(undefined),
  } as unknown as NotificationStore;
}

async function setup(store: NotificationStore) {
  TestBed.overrideComponent(NotificationListPage, {
    remove: { imports: [TranslocoPipe] },
    add: { imports: [SyntheticTranslocoPipe] },
  });
  TestBed.overrideComponent(NotificationDetailPage, {
    remove: { imports: [TranslocoPipe] },
    add: { imports: [SyntheticTranslocoPipe] },
  });
  TestBed.configureTestingModule({
    providers: [
      provideRouter([
        { path: "notifications", component: NotificationListPage },
        { path: "notifications/:id", component: NotificationDetailPage },
      ]),
      { provide: NotificationStore, useValue: store },
    ],
  });
  return RouterTestingHarness.create();
}

test("inbox renders loading and empty states and passes axe accessibility checks", async () => {
  const store = createStore();
  const harness = await setup(store);
  const page = await harness.navigateByUrl(
    "/notifications",
    NotificationListPage,
  );
  await harness.fixture.whenStable();
  harness.detectChanges();

  expect(store.load).toHaveBeenCalledWith(false);
  expect(
    harness.routeNativeElement?.querySelector('[role="status"]')?.textContent,
  ).toContain("Loading");

  store.loading.set(false);
  store.loaded.set(true);
  harness.detectChanges();
  expect(harness.routeNativeElement?.textContent).toContain("No notifications");

  const main = document.createElement("main");
  const renderedPage = harness.routeNativeElement?.cloneNode(true);
  if (renderedPage === undefined || renderedPage === null)
    throw new Error("Missing rendered notification inbox.");
  main.append(renderedPage);
  document.body.append(main);
  try {
    await expectNoAxeViolations(main);
  } finally {
    main.remove();
  }
  expect(page).toBeInstanceOf(NotificationListPage);
});

test("inbox bell announces its localized visible count and falls back when unavailable", async () => {
  const store = createStore();
  const harness = await setup(store);
  await harness.navigateByUrl("/notifications", NotificationListPage);
  harness.detectChanges();

  const bell = harness.routeNativeElement?.querySelector(".notification-bell");
  expect(bell?.textContent?.trim()).toBe("1");
  expect(bell?.getAttribute("aria-label")).toBe("Unread notifications: 1");

  store.unreadCount.set({
    total: 0,
    byCategory: { RESERVATIONS: 0, VERIFICATION: 0, FULFILLMENT: 0, SYSTEM: 0 },
  });
  harness.detectChanges();
  expect(bell?.querySelector(".notification-badge")).toBeNull();
  expect(bell?.getAttribute("aria-label")).toBe("Unread notifications: 0");

  store.unreadCount.set(null);
  harness.detectChanges();
  expect(bell?.getAttribute("aria-label")).toBe("Notifications");
});

test("inbox shows an error with retry and invokes the unread action", async () => {
  const store = createStore();
  const harness = await setup(store);
  await harness.navigateByUrl("/notifications", NotificationListPage);
  await harness.fixture.whenStable();
  harness.detectChanges();

  store.error.set(syntheticError);
  store.loading.set(false);
  store.items.set([syntheticItem]);
  store.loaded.set(true);
  harness.detectChanges();

  const root = harness.routeNativeElement;
  expect(root?.querySelector('[role="alert"]')?.textContent).toContain(
    "SYNTHETIC_FAILURE",
  );
  const retry = Array.from(root?.querySelectorAll("button") ?? []).find(
    (button) => button.textContent?.trim() === "Retry",
  );
  if (retry === undefined) throw new Error("Missing inbox retry button.");
  retry.click();
  harness.detectChanges();
  expect(store.load).toHaveBeenCalledTimes(2);

  const markRead = Array.from(root?.querySelectorAll("button") ?? []).find(
    (button) => button.textContent?.trim() === "Mark read",
  );
  if (markRead === undefined) throw new Error("Missing mark-read button.");
  markRead.click();
  expect(store.markRead).toHaveBeenCalledWith(NOTIFICATION_ID);
  const markAllRead = Array.from(root?.querySelectorAll("button") ?? []).find(
    (button) => button.textContent?.trim() === "Mark all read",
  );
  if (markAllRead === undefined)
    throw new Error("Missing mark-all-read button.");
  markAllRead.click();
  expect(store.markAllRead).toHaveBeenCalledOnce();
});

test("detail renders loading and error/retry states, then invokes mark read", async () => {
  const store = createStore();
  const harness = await setup(store);
  await harness.navigateByUrl(
    `/notifications/${NOTIFICATION_ID}`,
    NotificationDetailPage,
  );
  await harness.fixture.whenStable();
  harness.detectChanges();

  expect(store.open).toHaveBeenCalledWith(NOTIFICATION_ID);
  expect(
    harness.routeNativeElement?.querySelector('[role="status"]')?.textContent,
  ).toContain("Loading");

  store.detailLoading.set(false);
  store.detailError.set(syntheticError);
  harness.detectChanges();
  const root = harness.routeNativeElement;
  expect(root?.querySelector('[role="alert"]')?.textContent).toContain(
    "SYNTHETIC_FAILURE",
  );
  const retry = Array.from(root?.querySelectorAll("button") ?? []).find(
    (button) => button.textContent?.trim() === "Retry",
  );
  if (retry === undefined) throw new Error("Missing detail retry button.");
  retry.click();
  harness.detectChanges();
  expect(store.open).toHaveBeenCalledTimes(2);

  store.detailError.set(null);
  store.detail.set(syntheticItem);
  harness.detectChanges();
  expect(root?.textContent).toContain(syntheticItem.title);
  const markRead = Array.from(root?.querySelectorAll("button") ?? []).find(
    (button) => button.textContent?.trim() === "Mark read",
  );
  if (markRead === undefined)
    throw new Error("Missing detail mark-read button.");
  markRead.click();
  expect(store.markRead).toHaveBeenCalledWith(NOTIFICATION_ID);
});
