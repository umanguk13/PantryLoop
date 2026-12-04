// Preference management (task 9.6, FR-040 to FR-045, FR-060, FR-061). Proceeds on the
// documented assumptions A-01/A-02 pending OD-02/OD-03: no default is invented in code;
// an unset configured default fails the dependent read closed with POLICY_NOT_CONFIGURED.
import { AppError } from "@pantryloop/backend-common";
import type {
  Channel,
  NotificationCategory,
} from "../domain/notification-types.ts";
import { resolveChannelEnabled } from "../domain/preference-resolution.ts";
import type { PreferenceValue } from "../domain/preference-resolution.ts";
import type { NotificationPolicyConfig } from "../infrastructure/policy/policy-config.ts";
import type { RecipientScope } from "../infrastructure/prisma/notification.repository.ts";
import type { UnitOfWork } from "../infrastructure/prisma/unit-of-work.ts";
import { policyNotConfigured } from "../presentation/errors.ts";

export const PREFERENCE_CATEGORIES: readonly NotificationCategory[] = [
  "RESERVATIONS",
  "VERIFICATION",
  "FULFILLMENT",
  "SYSTEM",
];

export type PreferenceSource = "USER" | "ORGANIZATION" | "DEFAULT";

export interface PreferenceView {
  readonly category: NotificationCategory;
  readonly channel: Channel;
  readonly enabled: boolean;
  readonly source: PreferenceSource;
}

export interface PreferenceWriteInput {
  readonly category: NotificationCategory;
  readonly channel: Channel;
  readonly enabled: boolean;
}

interface Deps {
  readonly uow: UnitOfWork;
  readonly policy: NotificationPolicyConfig;
}

type StoredRow = {
  readonly category: string;
  readonly channel: string;
  readonly enabled: boolean;
};

const asValue = (
  row: StoredRow | null,
  category: NotificationCategory,
): PreferenceValue | undefined =>
  row === null
    ? undefined
    : { category, channel: "IN_APP", enabled: row.enabled };

const CATEGORY_SET: ReadonlySet<string> = new Set(PREFERENCE_CATEGORIES);
const CHANNEL_SET: ReadonlySet<string> = new Set([
  "IN_APP",
  "EMAIL",
  "WHATSAPP",
  "PUSH",
  "SMS",
]);

const storedViews = (
  rows: readonly StoredRow[],
  source: PreferenceSource,
): PreferenceView[] =>
  rows
    .filter((row) => row.channel !== "IN_APP")
    .map((row) => {
      if (!CATEGORY_SET.has(row.category) || !CHANNEL_SET.has(row.channel)) {
        throw new AppError(
          500,
          "INTERNAL_ERROR",
          "A stored preference cannot be displayed safely.",
        );
      }
      return {
        category: row.category as NotificationCategory,
        channel: row.channel as Channel,
        enabled: row.enabled,
        source,
      };
    });

/** Resolved IN_APP enablement per category plus stored inactive-channel toggles. */
export function getUserPreferences(
  deps: Deps,
  scope: RecipientScope,
): Promise<PreferenceView[]> {
  return deps.uow.run(async (ctx) => {
    const views: PreferenceView[] = [];
    for (const category of PREFERENCE_CATEGORIES) {
      const [userRow, organizationRow] = await Promise.all([
        ctx.preferences.findUser(scope, category, "IN_APP"),
        ctx.preferences.findOrganization(scope, category, "IN_APP"),
      ]);
      const enabled = resolveChannelEnabled(
        category,
        "IN_APP",
        asValue(userRow, category),
        asValue(organizationRow, category),
        deps.policy.defaultChannelEnabled?.[category],
      );
      // FR-042: an unset configured default fails the dependent read closed.
      if (enabled === "POLICY_NOT_CONFIGURED") throw policyNotConfigured();
      views.push({
        category,
        channel: "IN_APP",
        enabled,
        source:
          userRow !== null
            ? "USER"
            : organizationRow !== null
              ? "ORGANIZATION"
              : "DEFAULT",
      });
    }
    views.push(...storedViews(await ctx.preferences.listUser(scope), "USER"));
    return views;
  });
}

/** FR-043: applies to Notifications created after the write; audited (FR-060). */
export function putUserPreference(
  deps: Deps,
  scope: RecipientScope,
  input: PreferenceWriteInput,
): Promise<PreferenceView> {
  return deps.uow.run(async (ctx) => {
    const row = await ctx.preferences.setUser(
      scope,
      input.category,
      input.channel,
      input.enabled,
    );
    await ctx.audit.record({
      actor: scope.userId,
      outcome: "SUCCESS",
      entry: {
        action: "PREFERENCE_CHANGED",
        resource: "preference",
        metadata: {
          scope: "USER",
          category: input.category,
          channel: input.channel,
          enabled: row.enabled,
        },
      },
    });
    return {
      category: input.category,
      channel: input.channel,
      enabled: row.enabled,
      source: "USER",
    };
  });
}

/** Organization-level resolved view; the router enforces Admin_Role (FR-045). */
export function getOrganizationPreferences(
  deps: Deps,
  scope: RecipientScope,
): Promise<PreferenceView[]> {
  return deps.uow.run(async (ctx) => {
    const views: PreferenceView[] = [];
    for (const category of PREFERENCE_CATEGORIES) {
      const organizationRow = await ctx.preferences.findOrganization(
        scope,
        category,
        "IN_APP",
      );
      const enabled = resolveChannelEnabled(
        category,
        "IN_APP",
        undefined,
        asValue(organizationRow, category),
        deps.policy.defaultChannelEnabled?.[category],
      );
      if (enabled === "POLICY_NOT_CONFIGURED") throw policyNotConfigured();
      views.push({
        category,
        channel: "IN_APP",
        enabled,
        source: organizationRow !== null ? "ORGANIZATION" : "DEFAULT",
      });
    }
    views.push(
      ...storedViews(
        await ctx.preferences.listOrganization(scope),
        "ORGANIZATION",
      ),
    );
    return views;
  });
}

export function putOrganizationPreference(
  deps: Deps,
  scope: RecipientScope,
  input: PreferenceWriteInput,
): Promise<PreferenceView> {
  return deps.uow.run(async (ctx) => {
    const row = await ctx.preferences.setOrganization(
      scope,
      input.category,
      input.channel,
      input.enabled,
    );
    await ctx.audit.record({
      actor: scope.userId,
      outcome: "SUCCESS",
      entry: {
        action: "PREFERENCE_CHANGED",
        resource: "preference",
        metadata: {
          scope: "ORGANIZATION",
          ...(scope.organizationId !== null && {
            organizationId: scope.organizationId,
          }),
          category: input.category,
          channel: input.channel,
          enabled: row.enabled,
        },
      },
    });
    return {
      category: input.category,
      channel: input.channel,
      enabled: row.enabled,
      source: "ORGANIZATION",
    };
  });
}
