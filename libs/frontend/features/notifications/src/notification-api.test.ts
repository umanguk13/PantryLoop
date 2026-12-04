import { createApplication } from "@angular/platform-browser";
import { runInInjectionContext } from "@angular/core";
import {
  API_CLIENT,
  ApiClient,
  normalizeHttpError,
  type PreparedRequest,
} from "@pantryloop/frontend/core/api";
import { AUTH_ADAPTER } from "@pantryloop/frontend/core/auth";
import { createFakeAuthAdapter } from "@pantryloop/frontend/core/auth/testing";
import { afterEach, expect, test, vi } from "vitest";
import { NotificationApi, type NotificationItem } from "./notification-api.ts";
import { NotificationStore } from "./notification-store.ts";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const SECOND_ORG_ID = "33333333-3333-4333-8333-333333333333";
const NOTIFICATION_ID = "22222222-2222-4222-8222-222222222222";
const item: NotificationItem = {
  id: NOTIFICATION_ID,
  notificationType: "RESERVATION_ACCEPTED",
  category: "RESERVATIONS",
  title: "Reservation accepted",
  body: "A reservation was accepted.",
  deepLink: "/reservations",
  readState: "UNREAD",
  readAt: null,
  createdAt: "2030-01-01T10:00:00Z",
};
const unreadCount = {
  total: 1,
  byCategory: {
    RESERVATIONS: 1,
    VERIFICATION: 0,
    FULFILLMENT: 0,
    SYSTEM: 0,
  },
};
const cleanup: (() => void)[] = [];

afterEach(() => cleanup.splice(0).forEach((destroy) => destroy()));

interface HarnessOptions {
  readonly twoOrganizations?: boolean;
  readonly restoreSession?: boolean;
  readonly beforeResponse?: (request: PreparedRequest) => Promise<void>;
  readonly unreadCountResponse?: (requestNumber: number) => typeof unreadCount;
  readonly pageResponse?: (request: PreparedRequest) => {
    readonly items: readonly NotificationItem[];
    readonly nextCursor: string | null;
  } | null;
  readonly detailResponse?: (
    request: PreparedRequest,
  ) => NotificationItem | null;
}

async function harness(
  failMarkAll = false,
  createStore = false,
  options: HarnessOptions = {},
): Promise<{
  readonly app: Awaited<ReturnType<typeof createApplication>>;
  readonly api: NotificationApi;
  readonly store: NotificationStore | null;
  readonly requests: PreparedRequest[];
  readonly auth: ReturnType<typeof createFakeAuthAdapter>;
}> {
  const memberships = options.twoOrganizations
    ? [
        {
          organizationId: USER_ID,
          organizationType: "NGO" as const,
          role: "NGO_ADMIN" as const,
          organizationStatus: "VERIFIED" as const,
        },
        {
          organizationId: SECOND_ORG_ID,
          organizationType: "NGO" as const,
          role: "NGO_ADMIN" as const,
          organizationStatus: "VERIFIED" as const,
        },
      ]
    : [];
  const auth = createFakeAuthAdapter({
    restorable: {
      userId: USER_ID,
      activeOrganizationId: USER_ID,
      memberships,
    },
  });
  if (options.restoreSession !== false) await auth.restoreSession();
  const requests: PreparedRequest[] = [];
  let unreadCountRequests = 0;
  const client = new ApiClient({
    runtime: { apiBaseUrl: "https://synthetic.example.test" },
    platform: "web",
    context: {
      getActiveOrganizationId: () =>
        auth.currentContext?.activeOrganizationId ?? null,
      getLocale: () => "en",
    },
    tokens: auth,
    transport: async (request) => {
      requests.push(request);
      await options.beforeResponse?.(request);
      if (failMarkAll && request.path === "/notifications/read-all") {
        throw normalizeHttpError({
          status: 503,
          body: {
            error: {
              code: "POLICY_NOT_CONFIGURED",
              message: "Policy is not configured.",
              correlationId: "synthetic-correlation",
            },
          },
        });
      }
      const body =
        request.path === "/notifications/unread-count"
          ? (options.unreadCountResponse?.(++unreadCountRequests) ??
            unreadCount)
          : request.path === "/notifications/read-all"
            ? { updatedCount: 1 }
            : request.path === `/notifications/${NOTIFICATION_ID}/read`
              ? { ...item, readState: "READ", readAt: "2030-01-01T11:00:00Z" }
              : request.path === "/notifications" ||
                  request.path === "/activity"
                ? (options.pageResponse?.(request) ?? {
                    items: [item],
                    nextCursor: null,
                  })
                : (options.detailResponse?.(request) ?? item);
      return {
        status: 200,
        body,
        headers: {},
        correlationId: "synthetic-correlation",
      };
    },
  });
  const app = await createApplication({
    providers: [
      { provide: AUTH_ADAPTER, useValue: auth },
      { provide: API_CLIENT, useValue: client },
      NotificationApi,
    ],
  });
  cleanup.push(() => app.destroy());
  return {
    app,
    api: runInInjectionContext(app.injector, () => new NotificationApi()),
    store: createStore
      ? runInInjectionContext(app.injector, () => new NotificationStore())
      : null,
    requests,
    auth,
  };
}

test("uses the documented inbox/activity, unread-count and read-state contracts", async () => {
  const { api, requests } = await harness();
  const controller = new AbortController();
  const page = await api.list(
    false,
    { readState: "UNREAD", category: "RESERVATIONS" },
    controller.signal,
  );
  await api.list(true, {}, controller.signal);
  const count = await api.unreadCount(controller.signal);
  await api.markRead(NOTIFICATION_ID, controller.signal);
  await api.markAllRead("SYSTEM", controller.signal);

  expect(page.items[0]?.id).toBe(NOTIFICATION_ID);
  expect(count.total).toBe(1);
  expect(requests.map(({ path }) => path)).toEqual([
    "/notifications",
    "/activity",
    "/notifications/unread-count",
    `/notifications/${NOTIFICATION_ID}/read`,
    "/notifications/read-all",
  ]);
  const inboxRequest = requests[0];
  const readAllRequest = requests[4];
  if (inboxRequest === undefined || readAllRequest === undefined)
    throw new Error("Expected inbox and mark-all-read requests.");
  expect(new URL(inboxRequest.url).searchParams.get("readState")).toBe(
    "UNREAD",
  );
  expect(new URL(inboxRequest.url).searchParams.get("category")).toBe(
    "RESERVATIONS",
  );
  expect(inboxRequest.headers["X-Active-Organization-Id"]).toBe(USER_ID);
  expect(readAllRequest.body).toEqual({ category: "SYSTEM" });
  expect(requests[3]?.headers["Idempotency-Key"]).toBeUndefined();
  expect(requests[4]?.headers["Idempotency-Key"]).toBeUndefined();
});

test("a policy failure from mark-all-read remains an error, never a success", async () => {
  const { store, requests } = await harness(true, true);
  if (store === null) throw new Error("Store was not created.");
  await store.markAllRead();
  expect(store.actionError()?.code).toBe("POLICY_NOT_CONFIGURED");
  expect(store.markedCount()).toBeNull();
  await store.retryAction();
  expect(
    requests.filter((request) => request.path === "/notifications/read-all"),
  ).toHaveLength(2);
  expect(store.markedCount()).toBeNull();
});

test("marking read removes that item from the active unread filter", async () => {
  const { store } = await harness(false, true);
  if (store === null) throw new Error("Store was not created.");
  const nextItem = { ...item, id: "33333333-3333-4333-8333-333333333333" };
  store.readState.set("UNREAD");
  store.items.set([item, nextItem]);

  await store.markRead(NOTIFICATION_ID);

  expect(store.items()).toEqual([nextItem]);
});

test("read actions ignore duplicate and cross-action submissions while pending", async () => {
  const { store, requests } = await harness(false, true);
  if (store === null) throw new Error("Store was not created.");

  await Promise.all([
    store.markRead(NOTIFICATION_ID),
    store.markRead(NOTIFICATION_ID),
    store.markAllRead(),
  ]);
  expect(
    requests.filter((request) =>
      request.path.endsWith(`/${NOTIFICATION_ID}/read`),
    ),
  ).toHaveLength(1);
  expect(
    requests.filter((request) => request.path === "/notifications/read-all"),
  ).toHaveLength(0);

  await Promise.all([
    store.markAllRead(),
    store.markAllRead(),
    store.markRead(NOTIFICATION_ID),
  ]);
  expect(
    requests.filter((request) =>
      request.path.endsWith(`/${NOTIFICATION_ID}/read`),
    ),
  ).toHaveLength(1);
  expect(
    requests.filter((request) => request.path === "/notifications/read-all"),
  ).toHaveLength(1);
});

test("reloads the active inbox and detail under the newly selected organization", async () => {
  const { app, auth, requests, store } = await harness(false, true, {
    twoOrganizations: true,
  });
  if (store === null) throw new Error("Store was not created.");
  await app.whenStable();

  await store.load(false);
  expect(store.items()).toEqual([item]);
  await auth.switchOrganization(SECOND_ORG_ID);
  await vi.waitFor(() => {
    expect(
      requests.some(
        (request) =>
          request.path === "/notifications" &&
          request.headers["X-Active-Organization-Id"] === SECOND_ORG_ID,
      ),
    ).toBe(true);
    expect(store.loading()).toBe(false);
  });
  expect(store.items()).toEqual([item]);

  await store.open(NOTIFICATION_ID);
  await auth.switchOrganization(USER_ID);
  await vi.waitFor(() => {
    expect(
      requests.some(
        (request) =>
          request.path === `/notifications/${NOTIFICATION_ID}` &&
          request.headers["X-Active-Organization-Id"] === USER_ID,
      ),
    ).toBe(true);
    expect(store.detail()?.id).toBe(NOTIFICATION_ID);
  });
});

test("retries an inbox opened before initial session restoration", async () => {
  const { app, auth, requests, store } = await harness(false, true, {
    restoreSession: false,
  });
  if (store === null) throw new Error("Store was not created.");
  await app.whenStable();

  await store.load(false);
  expect(store.loaded()).toBe(false);
  await auth.restoreSession();
  await vi.waitFor(() => {
    expect(
      requests.some(
        (request) =>
          request.path === "/notifications" &&
          request.headers["X-Active-Organization-Id"] === USER_ID,
      ),
    ).toBe(true);
    expect(store.loaded()).toBe(true);
  });
  expect(store.items()).toEqual([item]);
});

test("late inbox and detail responses from the previous organization stay discarded", async () => {
  let releaseOldList: (() => void) | undefined;
  let markOldListStarted: (() => void) | undefined;
  const oldListStarted = new Promise<void>((resolve) => {
    markOldListStarted = resolve;
  });
  let releaseOldDetail: (() => void) | undefined;
  let markOldDetailStarted: (() => void) | undefined;
  const oldDetailStarted = new Promise<void>((resolve) => {
    markOldDetailStarted = resolve;
  });
  const oldListGate = new Promise<void>((resolve) => {
    releaseOldList = resolve;
  });
  const oldDetailGate = new Promise<void>((resolve) => {
    releaseOldDetail = resolve;
  });
  const { app, auth, store } = await harness(false, true, {
    twoOrganizations: true,
    beforeResponse: async (request) => {
      if (
        request.path === "/notifications" &&
        request.headers["X-Active-Organization-Id"] === USER_ID
      ) {
        markOldListStarted?.();
        await oldListGate;
      } else if (
        request.path === `/notifications/${NOTIFICATION_ID}` &&
        request.headers["X-Active-Organization-Id"] === SECOND_ORG_ID
      ) {
        markOldDetailStarted?.();
        await oldDetailGate;
      }
    },
    pageResponse: (request) => ({
      items: [
        {
          ...item,
          title:
            request.headers["X-Active-Organization-Id"] === SECOND_ORG_ID
              ? "Synthetic organization two inbox"
              : "Synthetic organization one inbox",
        },
      ],
      nextCursor: null,
    }),
    detailResponse: (request) => ({
      ...item,
      title:
        request.headers["X-Active-Organization-Id"] === SECOND_ORG_ID
          ? "Synthetic organization two detail"
          : "Synthetic organization one detail",
    }),
  });
  if (store === null) throw new Error("Store was not created.");
  await app.whenStable();

  const oldListLoad = store.load(false);
  await oldListStarted;
  await auth.switchOrganization(SECOND_ORG_ID);
  await vi.waitFor(() =>
    expect(store.items()[0]?.title).toBe("Synthetic organization two inbox"),
  );
  releaseOldList?.();
  await oldListLoad;
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(store.items()[0]?.title).toBe("Synthetic organization two inbox");

  const oldDetailLoad = store.open(NOTIFICATION_ID);
  await oldDetailStarted;
  await auth.switchOrganization(USER_ID);
  await vi.waitFor(() =>
    expect(store.detail()?.title).toBe("Synthetic organization one detail"),
  );
  releaseOldDetail?.();
  await oldDetailLoad;
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(store.detail()?.title).toBe("Synthetic organization one detail");
});

test("newer count responses win without discarding a concurrent list page", async () => {
  let releaseOldCount: (() => void) | undefined;
  let markOldCountFinished: (() => void) | undefined;
  let oldCountFinished = new Promise<void>((resolve) => {
    markOldCountFinished = resolve;
  });
  let holdNextCount = false;
  let countResponseNumber = 0;
  const nextItem: NotificationItem = {
    ...item,
    id: "44444444-4444-4444-8444-444444444444",
    title: "Synthetic next-page update",
  };
  const oldCountGate = new Promise<void>((resolve) => {
    releaseOldCount = resolve;
  });
  const { app, store } = await harness(false, true, {
    beforeResponse: async (request) => {
      if (request.path === "/notifications/unread-count" && holdNextCount) {
        holdNextCount = false;
        await oldCountGate;
        markOldCountFinished?.();
      }
    },
    unreadCountResponse: (requestNumber) => {
      countResponseNumber = requestNumber;
      return {
        ...unreadCount,
        total: requestNumber,
      };
    },
    pageResponse: (request) =>
      new URL(request.url).searchParams.get("cursor") === "next-page"
        ? { items: [nextItem], nextCursor: null }
        : null,
  });
  if (store === null) throw new Error("Store was not created.");
  await app.whenStable();

  store.items.set([item]);
  store.loaded.set(true);
  store.nextCursor.set("next-page");
  holdNextCount = true;
  oldCountFinished = new Promise<void>((resolve) => {
    markOldCountFinished = resolve;
  });
  await store.load(false, "next-page");
  expect(store.items()).toEqual([item, nextItem]);

  await store.refreshUnreadCount();
  const newestCount = countResponseNumber;
  expect(store.unreadCount()?.total).toBe(newestCount);
  releaseOldCount?.();
  await oldCountFinished;
  await new Promise((resolve) => setTimeout(resolve, 0));

  expect(store.unreadCount()?.total).toBe(newestCount);
  expect(store.items()).toEqual([item, nextItem]);
});
