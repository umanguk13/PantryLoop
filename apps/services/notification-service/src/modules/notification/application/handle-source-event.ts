// Shared source-event orchestration (task 7.1). Runs inside one transaction per event:
// Inbox dedupe (FR-001, FR-002), explicit recipient resolution via the per-event
// resolver (FR-004 — never a synchronous service call), Role_Target filtering (FR-007),
// preference suppression (FR-006), template lookup with fallback-Locale behavior
// (FR-023), safe rendering (FR-020, FR-022, PRV-002) and transactional Notification
// plus Delivery_Attempt persistence (FR-005, FR-050, FR-051). A thrown error aborts
// the transaction and propagates to the caller's retry mechanism (FR-008).
import { AppError } from "@pantryloop/backend-common";
import { findPrivateData } from "@pantryloop/contracts";
import type { EventEnvelope } from "@pantryloop/contracts";
import { buildDeepLink } from "../domain/deep-link.ts";
import type { NotificationTypeDefinition } from "../domain/notification-type-catalog.ts";
import type {
  Channel,
  NotificationCategory,
  Recipient,
} from "../domain/notification-types.ts";
import { resolveChannelEnabled } from "../domain/preference-resolution.ts";
import type { PreferenceValue } from "../domain/preference-resolution.ts";
import { isRoleTargeted } from "../domain/role-target.ts";
import { renderTemplate } from "../domain/template-rendering.ts";
import type { ChannelSenderRegistry } from "../infrastructure/channels/channel-sender.ts";
import type { NotificationPolicyConfig } from "../infrastructure/policy/policy-config.ts";
import type { UnitOfWork } from "../infrastructure/prisma/unit-of-work.ts";
import { policyNotConfigured } from "../presentation/errors.ts";

export type HandleResult =
  "created" | "suppressed" | "templateMissing" | "duplicate" | "noRecipients";

/** Reads only the event's own payload fields; never calls another service (FR-004). */
export type RecipientResolver = (
  payload: Readonly<Record<string, unknown>>,
) => readonly Recipient[];

/** One binding per Notification_Type, supplied by the owning consumer module. */
export interface SourceEventBinding {
  readonly definition: NotificationTypeDefinition;
  readonly resolveRecipients: RecipientResolver;
  /** Identifier-shaped values from the event's own payload only (FR-004, FR-024). */
  readonly extractPlaceholders: (
    payload: Readonly<Record<string, unknown>>,
  ) => Readonly<Record<string, string | number>>;
}

export interface HandleSourceEventDeps {
  readonly uow: UnitOfWork;
  readonly channels: ChannelSenderRegistry;
  readonly policy: NotificationPolicyConfig;
}

const STORED_INACTIVE_CHANNELS: readonly Channel[] = [
  "EMAIL",
  "WHATSAPP",
  "PUSH",
  "SMS",
];

const toPreferenceValue = (
  row: { category: string; channel: string; enabled: boolean } | null,
  category: NotificationCategory,
  channel: Channel,
): PreferenceValue | undefined =>
  row === null ? undefined : { category, channel, enabled: row.enabled };

export async function handleSourceEvent(
  deps: HandleSourceEventDeps,
  envelope: EventEnvelope,
  binding: SourceEventBinding,
): Promise<HandleResult> {
  const def = binding.definition;
  const payload = envelope.payload as Readonly<Record<string, unknown>>;
  return deps.uow.run(async (ctx) => {
    if (!(await ctx.inbox.tryRecord(envelope.eventId))) return "duplicate";
    const recipients = binding
      .resolveRecipients(payload)
      .filter((recipient) => isRoleTargeted(def, recipient.role));
    if (recipients.length === 0) return "noRecipients";
    const placeholders = binding.extractPlaceholders(payload);
    let created = 0;
    let templateMissing = 0;
    for (const recipient of recipients) {
      const scope = {
        userId: recipient.userId,
        organizationId: recipient.organizationId,
      };
      const [userRow, organizationRow] = await Promise.all([
        ctx.preferences.findUser(scope, def.category, "IN_APP"),
        ctx.preferences.findOrganization(scope, def.category, "IN_APP"),
      ]);
      const enabled = resolveChannelEnabled(
        def.category,
        "IN_APP",
        toPreferenceValue(userRow, def.category, "IN_APP"),
        toPreferenceValue(organizationRow, def.category, "IN_APP"),
        deps.policy.defaultChannelEnabled?.[def.category],
      );
      // FR-042: an unset default rejects the dependent event-driven creation.
      if (enabled === "POLICY_NOT_CONFIGURED") throw policyNotConfigured();
      if (!enabled) {
        await ctx.deliveryAttempts.create({
          channel: "IN_APP",
          status: "SUPPRESSED_BY_PREFERENCE",
        });
        continue;
      }
      // A-03: the resolved Locale is the configured fallback until a profile
      // locale source exists; an unset fallback fails closed (FS-008, OD-04).
      const locale = deps.policy.fallbackLocale;
      if (locale === undefined) throw policyNotConfigured();
      const template = await ctx.templates.findActive(
        def.notificationType,
        locale,
      );
      if (template === null) {
        await ctx.deliveryAttempts.create({
          channel: "IN_APP",
          status: "TEMPLATE_MISSING",
        });
        templateMissing++;
        continue;
      }
      const rendered = renderTemplate(template, placeholders);
      const deepLink = buildDeepLink(def, placeholders);
      if (typeof deepLink !== "string") {
        throw new AppError(
          500,
          "INTERNAL_ERROR",
          "A notification link could not be constructed safely.",
        );
      }
      // PRV-002: reject storage on a private-data finding; never log the value.
      if (
        findPrivateData({
          title: rendered.title,
          body: rendered.body,
          deepLink,
        }).length > 0
      ) {
        throw new AppError(
          500,
          "INTERNAL_ERROR",
          "A rendered notification failed the private-data guard.",
        );
      }
      const row = await ctx.notifications.create({
        userId: recipient.userId,
        organizationId: recipient.organizationId,
        notificationType: def.notificationType,
        category: def.category,
        title: rendered.title,
        body: rendered.body,
        deepLink,
        sourceEventId: envelope.eventId,
      });
      created++;
      const channels: Channel[] = ["IN_APP"];
      for (const channel of STORED_INACTIVE_CHANNELS) {
        const [userToggle, organizationToggle] = await Promise.all([
          ctx.preferences.findUser(scope, def.category, channel),
          ctx.preferences.findOrganization(scope, def.category, channel),
        ]);
        // FR-051: a stored-but-inactive Channel toggle set to enabled still
        // records its Delivery_Attempt (NOT_IMPLEMENTED).
        if ((userToggle?.enabled ?? organizationToggle?.enabled) === true) {
          channels.push(channel);
        }
      }
      for (const channel of channels) {
        const sender = deps.channels.get(channel);
        if (sender === undefined) {
          throw new AppError(
            500,
            "INTERNAL_ERROR",
            "A channel sender is not registered.",
          );
        }
        const status = await sender.send({
          recipient,
          title: rendered.title,
          body: rendered.body,
          deepLink,
        });
        await ctx.deliveryAttempts.create({
          notificationId: row.id,
          channel,
          status,
        });
      }
    }
    if (created > 0) return "created";
    if (templateMissing > 0) return "templateMissing";
    return "suppressed";
  });
}
