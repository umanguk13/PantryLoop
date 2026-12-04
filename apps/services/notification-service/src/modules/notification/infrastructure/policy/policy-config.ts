import type { NotificationCategory } from "../../domain/notification-types.ts";

export interface NotificationPolicyConfig {
  readonly defaultChannelEnabled?: Readonly<
    Partial<Record<NotificationCategory, boolean>>
  >;
  readonly fallbackLocale?: string;
  readonly listDefaultLimit: number;
  readonly listMaxLimit: number;
  readonly consumerMaxRetries?: number;
  readonly consumerBackoffMs?: number;
}

export interface NotificationPolicySource {
  readonly NOTIFICATION_DEFAULT_CHANNEL_ENABLED?:
    Partial<Record<NotificationCategory, boolean>> | undefined;
  readonly NOTIFICATION_FALLBACK_LOCALE?: string | undefined;
  readonly NOTIFICATION_LIST_DEFAULT_LIMIT: number;
  readonly NOTIFICATION_LIST_MAX_LIMIT: number;
  readonly CONSUMER_MAX_RETRIES?: number | undefined;
  readonly CONSUMER_BACKOFF_MS?: number | undefined;
}

export const NOTIFICATION_POLICY_ENV_VARS = [
  "NOTIFICATION_DEFAULT_CHANNEL_ENABLED",
  "NOTIFICATION_FALLBACK_LOCALE",
] as const;

export const toNotificationPolicyConfig = (
  source: NotificationPolicySource,
): NotificationPolicyConfig => ({
  ...(source.NOTIFICATION_DEFAULT_CHANNEL_ENABLED !== undefined && {
    defaultChannelEnabled: source.NOTIFICATION_DEFAULT_CHANNEL_ENABLED,
  }),
  ...(source.NOTIFICATION_FALLBACK_LOCALE !== undefined && {
    fallbackLocale: source.NOTIFICATION_FALLBACK_LOCALE,
  }),
  listDefaultLimit: source.NOTIFICATION_LIST_DEFAULT_LIMIT,
  listMaxLimit: source.NOTIFICATION_LIST_MAX_LIMIT,
  ...(source.CONSUMER_MAX_RETRIES !== undefined && {
    consumerMaxRetries: source.CONSUMER_MAX_RETRIES,
  }),
  ...(source.CONSUMER_BACKOFF_MS !== undefined && {
    consumerBackoffMs: source.CONSUMER_BACKOFF_MS,
  }),
});
