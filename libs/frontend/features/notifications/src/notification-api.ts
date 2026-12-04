import { Injectable, inject } from "@angular/core";
import {
  API_CLIENT,
  idempotencyExempt,
  normalizeNonEnvelopeFailure,
  type ApiResponse,
} from "@pantryloop/frontend/core/api";
import { z } from "zod";

export const NOTIFICATION_CATEGORIES = [
  "RESERVATIONS",
  "VERIFICATION",
  "FULFILLMENT",
  "SYSTEM",
] as const;
export const POLICY_NOT_CONFIGURED_CODE = "POLICY_NOT_CONFIGURED";

export const notificationCategorySchema = z.enum(NOTIFICATION_CATEGORIES);
export type NotificationCategory = z.infer<typeof notificationCategorySchema>;
export type NotificationReadState = "UNREAD" | "READ";

const notificationItemSchema = z.object({
  id: z.uuid(),
  notificationType: z.string().min(1),
  category: notificationCategorySchema,
  title: z.string(),
  body: z.string(),
  deepLink: z.string(),
  readState: z.enum(["UNREAD", "READ"]),
  readAt: z.iso.datetime({ offset: true }).nullable(),
  createdAt: z.iso.datetime({ offset: true }),
});

export type NotificationItem = z.infer<typeof notificationItemSchema>;

const notificationListSchema = z.object({
  items: z.array(notificationItemSchema),
  nextCursor: z.string().nullable(),
});

const unreadCountSchema = z.object({
  total: z.number().int().nonnegative(),
  byCategory: z.object({
    RESERVATIONS: z.number().int().nonnegative(),
    VERIFICATION: z.number().int().nonnegative(),
    FULFILLMENT: z.number().int().nonnegative(),
    SYSTEM: z.number().int().nonnegative(),
  }),
});
export type NotificationUnreadCount = z.infer<typeof unreadCountSchema>;

const updatedCountSchema = z.object({
  updatedCount: z.number().int().nonnegative(),
});

function decode<T>(response: ApiResponse, schema: z.ZodType<T>): T {
  const parsed = schema.safeParse(response.body);
  if (!parsed.success) {
    throw normalizeNonEnvelopeFailure({
      kind: "contract",
      status: response.status,
      correlationIdHeader: response.correlationId ?? null,
    });
  }
  return parsed.data;
}

export interface NotificationListQuery {
  readonly cursor?: string | null;
  readonly readState?: NotificationReadState | null;
  readonly category?: NotificationCategory | null;
}

// @no-session-data: stateless central-client adapter; session data lives in NotificationStore
@Injectable({ providedIn: "root" })
export class NotificationApi {
  private readonly client = inject(API_CLIENT);

  async list(
    activity: boolean,
    query: NotificationListQuery,
    signal: AbortSignal,
  ) {
    return decode(
      await this.client.get(activity ? "/activity" : "/notifications", {
        query: {
          limit: 20,
          ...(query.cursor ? { cursor: query.cursor } : {}),
          ...(query.readState ? { readState: query.readState } : {}),
          ...(query.category ? { category: query.category } : {}),
        },
        signal,
      }),
      notificationListSchema,
    );
  }

  async unreadCount(signal: AbortSignal) {
    return decode(
      await this.client.get("/notifications/unread-count", { signal }),
      unreadCountSchema,
    );
  }

  async read(id: string, signal: AbortSignal) {
    return decode(
      await this.client.get(`/notifications/${id}`, { signal }),
      notificationItemSchema,
    );
  }

  async markRead(id: string, signal: AbortSignal) {
    return decode(
      await this.client.post(
        `/notifications/${id}/read`,
        {},
        idempotencyExempt("Mark-read is idempotent by notification id."),
        { signal },
      ),
      notificationItemSchema,
    );
  }

  async markAllRead(
    category: NotificationCategory | null,
    signal: AbortSignal,
  ) {
    return decode(
      await this.client.post(
        "/notifications/read-all",
        category === null ? {} : { category },
        idempotencyExempt(
          "Mark-all-read is an idempotent read-state operation.",
        ),
        { signal },
      ),
      updatedCountSchema,
    );
  }
}
