import type {
  Channel,
  NotificationCategory,
} from "../../domain/notification-types.ts";
import type { NotificationTx } from "./client.ts";
import type { Preference } from "./generated/client.ts";
import type { RecipientScope } from "./notification.repository.ts";

export class PreferenceRepository {
  private readonly tx: NotificationTx;

  constructor(tx: NotificationTx) {
    this.tx = tx;
  }

  findUser(
    scope: RecipientScope,
    category: NotificationCategory,
    channel: Channel,
  ) {
    return this.tx.preference.findFirst({
      where: { userId: scope.userId, organizationId: null, category, channel },
    });
  }

  findOrganization(
    scope: RecipientScope,
    category: NotificationCategory,
    channel: Channel,
  ) {
    if (scope.organizationId === null) return Promise.resolve(null);
    return this.tx.preference.findFirst({
      where: {
        userId: null,
        organizationId: scope.organizationId,
        category,
        channel,
      },
    });
  }

  /** Every stored user-level row of the caller (SEC-003 scope is mandatory). */
  listUser(scope: RecipientScope) {
    return this.tx.preference.findMany({
      where: { userId: scope.userId, organizationId: null },
      orderBy: [{ category: "asc" }, { channel: "asc" }],
    });
  }

  /** Every stored organization-level row of the caller's active organization. */
  listOrganization(scope: RecipientScope) {
    if (scope.organizationId === null)
      return Promise.resolve([] as Preference[]);
    return this.tx.preference.findMany({
      where: { userId: null, organizationId: scope.organizationId },
      orderBy: [{ category: "asc" }, { channel: "asc" }],
    });
  }

  async setUser(
    scope: RecipientScope,
    category: NotificationCategory,
    channel: Channel,
    enabled: boolean,
  ): Promise<Preference> {
    const rows = await this.tx.$queryRaw<Preference[]>`
      INSERT INTO "notification"."preference"
        ("user_id", "organization_id", "category", "channel", "enabled", "updated_at")
      VALUES (${scope.userId}, NULL, ${category}, ${channel}, ${enabled}, now())
      ON CONFLICT ("user_id", "category", "channel") WHERE "user_id" IS NOT NULL
      DO UPDATE SET "enabled" = EXCLUDED."enabled", "updated_at" = EXCLUDED."updated_at"
      RETURNING "id", "user_id" AS "userId", "organization_id" AS "organizationId",
        "category", "channel", "enabled", "updated_at" AS "updatedAt"`;
    const row = rows[0];
    if (row === undefined) throw new Error("Preference write returned no row.");
    return row;
  }

  async setOrganization(
    scope: RecipientScope,
    category: NotificationCategory,
    channel: Channel,
    enabled: boolean,
  ): Promise<Preference> {
    if (scope.organizationId === null) {
      throw new Error("An active organization is required.");
    }
    const rows = await this.tx.$queryRaw<Preference[]>`
      INSERT INTO "notification"."preference"
        ("user_id", "organization_id", "category", "channel", "enabled", "updated_at")
      VALUES (NULL, ${scope.organizationId}, ${category}, ${channel}, ${enabled}, now())
      ON CONFLICT ("organization_id", "category", "channel") WHERE "organization_id" IS NOT NULL
      DO UPDATE SET "enabled" = EXCLUDED."enabled", "updated_at" = EXCLUDED."updated_at"
      RETURNING "id", "user_id" AS "userId", "organization_id" AS "organizationId",
        "category", "channel", "enabled", "updated_at" AS "updatedAt"`;
    const row = rows[0];
    if (row === undefined) throw new Error("Preference write returned no row.");
    return row;
  }
}
