import type { Channel, NotificationCategory } from "./notification-types.ts";

export interface PreferenceValue {
  readonly category: NotificationCategory;
  readonly channel: Channel;
  readonly enabled: boolean;
}

export function resolveChannelEnabled(
  category: NotificationCategory,
  channel: Channel,
  userPreference: PreferenceValue | undefined,
  organizationPreference: PreferenceValue | undefined,
  configuredDefault: boolean | undefined,
): boolean | "POLICY_NOT_CONFIGURED" {
  for (const preference of [userPreference, organizationPreference]) {
    if (
      preference !== undefined &&
      (preference.category !== category || preference.channel !== channel)
    ) {
      throw new Error(
        "Preference does not match the requested category and channel.",
      );
    }
  }
  return (
    userPreference?.enabled ??
    organizationPreference?.enabled ??
    configuredDefault ??
    "POLICY_NOT_CONFIGURED"
  );
}
