export type NotificationCategory =
  "RESERVATIONS" | "VERIFICATION" | "FULFILLMENT" | "SYSTEM";

export type Channel = "IN_APP" | "EMAIL" | "WHATSAPP" | "PUSH" | "SMS";

export type PlatformRole =
  | "PLATFORM_ADMIN"
  | "DONOR_ADMIN"
  | "DONOR_STAFF"
  | "NGO_ADMIN"
  | "NGO_STAFF"
  | "DELIVERY_ADMIN"
  | "DELIVERY_OPERATOR";

export interface Recipient {
  readonly userId: string;
  readonly organizationId: string | null;
  readonly role: PlatformRole;
}
