import type { NotificationCategory } from "../../domain/notification-types.ts";
import type { NotificationTx } from "./client.ts";
import type { Prisma } from "./generated/client.ts";

export interface RecipientScope {
  readonly userId: string;
  readonly organizationId: string | null;
}

export interface NotificationCursor {
  readonly createdAt: Date;
  readonly id: string;
}

export class NotificationRepository {
  private readonly tx: NotificationTx;

  constructor(tx: NotificationTx) {
    this.tx = tx;
  }

  /** Event-driven creation path only (FR-005); user-initiated paths never create. */
  create(data: {
    readonly userId: string;
    readonly organizationId: string | null;
    readonly notificationType: string;
    readonly category: NotificationCategory;
    readonly title: string;
    readonly body: string;
    readonly deepLink: string;
    readonly sourceEventId: string;
  }) {
    return this.tx.notification.create({ data });
  }

  list(
    scope: RecipientScope,
    options: {
      readonly limit: number;
      readonly category?: NotificationCategory;
      readonly readState?: "UNREAD" | "READ";
      readonly cursor?: NotificationCursor;
    },
  ) {
    const where: Prisma.NotificationWhereInput = {
      userId: scope.userId,
      organizationId: scope.organizationId,
      ...(options.category !== undefined && { category: options.category }),
      ...(options.readState !== undefined && { readState: options.readState }),
      ...(options.cursor !== undefined && {
        OR: [
          { createdAt: { lt: options.cursor.createdAt } },
          {
            createdAt: options.cursor.createdAt,
            id: { lt: options.cursor.id },
          },
        ],
      }),
    };
    return this.tx.notification.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: options.limit,
    });
  }

  find(scope: RecipientScope, id: string) {
    return this.tx.notification.findFirst({
      where: { id, userId: scope.userId, organizationId: scope.organizationId },
    });
  }

  async markRead(scope: RecipientScope, id: string, now: Date) {
    await this.tx.notification.updateMany({
      where: {
        id,
        userId: scope.userId,
        organizationId: scope.organizationId,
        readState: "UNREAD",
      },
      data: { readState: "READ", readAt: now },
    });
    return this.find(scope, id);
  }

  markAllRead(
    scope: RecipientScope,
    now: Date,
    category?: NotificationCategory,
  ) {
    return this.tx.notification.updateMany({
      where: {
        userId: scope.userId,
        organizationId: scope.organizationId,
        readState: "UNREAD",
        ...(category !== undefined && { category }),
      },
      data: { readState: "READ", readAt: now },
    });
  }

  unreadCounts(scope: RecipientScope) {
    return this.tx.notification.groupBy({
      by: ["category"],
      where: {
        userId: scope.userId,
        organizationId: scope.organizationId,
        readState: "UNREAD",
      },
      _count: { _all: true },
    });
  }
}
