// Static Notification_Type catalog (task 2.1). One entry per type in the requirements'
// event consumption inventory. Pure data: no I/O, no framework or ORM imports (NFR-002).
// Role_Target follows assumption A-04 pending OD-05; the category grouping follows A-01
// pending OD-02. Placeholder allow-lists hold identifier-shaped fields only (FR-021,
// FR-024, PRV-001): no free-text, address, contact or decision-reason field is permitted.
import type {
  NotificationCategory,
  PlatformRole,
} from "./notification-types.ts";

export interface NotificationTypeDefinition {
  readonly notificationType: string;
  readonly category: NotificationCategory;
  /** FR-007: exactly the roles a Notification of this type may be created for. */
  readonly roleTarget: ReadonlySet<PlatformRole>;
  /** Fixed route pattern; `{name}` segments must be on the allow-list (FR-024). */
  readonly deepLinkPattern: string;
  /** Reviewed identifier-shaped fields a Template of this type may reference (FR-021). */
  readonly allowedPlaceholderFields: ReadonlySet<string>;
}

/** A-04: Admin_Role members only. PLATFORM_ADMIN is never a Recipient (A-04). */
const ADMIN_ROLES: ReadonlySet<PlatformRole> = new Set([
  "DONOR_ADMIN",
  "NGO_ADMIN",
  "DELIVERY_ADMIN",
]);

/** A-04: Admin_Role plus staff/operator roles of the relevant Organization. */
const MEMBER_ROLES: ReadonlySet<PlatformRole> = new Set([
  "DONOR_ADMIN",
  "DONOR_STAFF",
  "NGO_ADMIN",
  "NGO_STAFF",
  "DELIVERY_ADMIN",
  "DELIVERY_OPERATOR",
]);

const definition = (
  notificationType: string,
  category: NotificationCategory,
  roleTarget: ReadonlySet<PlatformRole>,
  deepLinkPattern: string,
  allowedPlaceholderFields: readonly string[],
): NotificationTypeDefinition => ({
  notificationType,
  category,
  roleTarget,
  deepLinkPattern,
  allowedPlaceholderFields: new Set(allowedPlaceholderFields),
});

/**
 * Every Notification_Type of the PL-009 event consumption inventory. Fulfillment and
 * Impact types wait for their owning spec's event schemas (OD-06) and are not listed.
 */
export const NOTIFICATION_TYPE_CATALOG: readonly NotificationTypeDefinition[] =
  [
    definition(
      "VERIFICATION_DECIDED",
      "VERIFICATION",
      ADMIN_ROLES,
      "/organizations/verification",
      ["organizationId", "decision"],
    ),
    definition(
      "ORGANIZATION_SUSPENDED",
      "SYSTEM",
      ADMIN_ROLES,
      "/organizations/profile",
      ["organizationId"],
    ),
    definition(
      "ORGANIZATION_REACTIVATED",
      "SYSTEM",
      ADMIN_ROLES,
      "/organizations/profile",
      ["organizationId"],
    ),
    definition(
      "MEMBERSHIP_CHANGED",
      "SYSTEM",
      ADMIN_ROLES,
      "/organizations/members",
      ["organizationId", "role"],
    ),
    definition("DONATION_PUBLISHED", "SYSTEM", MEMBER_ROLES, "/donations", [
      "donationId",
    ]),
    definition("DONATION_PAUSED", "SYSTEM", MEMBER_ROLES, "/donations", [
      "donationId",
    ]),
    definition("DONATION_CANCELLED", "SYSTEM", MEMBER_ROLES, "/donations", [
      "donationId",
    ]),
    definition(
      "RESERVATION_REJECTED",
      "RESERVATIONS",
      MEMBER_ROLES,
      "/reservations",
      ["reservationId", "donationId"],
    ),
    definition(
      "DONATION_RESERVED",
      "RESERVATIONS",
      MEMBER_ROLES,
      "/donations/{donationId}",
      ["donationId", "reservationId"],
    ),
    definition(
      "RESERVATION_ACCEPTED",
      "RESERVATIONS",
      MEMBER_ROLES,
      "/reservations/{reservationId}",
      ["reservationId"],
    ),
    definition(
      "RESERVATION_EXPIRED",
      "RESERVATIONS",
      MEMBER_ROLES,
      "/reservations/{reservationId}",
      ["reservationId"],
    ),
    definition(
      "RESERVATION_CANCELLED",
      "RESERVATIONS",
      MEMBER_ROLES,
      "/reservations/{reservationId}",
      ["reservationId"],
    ),
    definition(
      "PICKUP_DETAILS_AUTHORIZED",
      "FULFILLMENT",
      MEMBER_ROLES,
      "/reservations/{reservationId}",
      ["reservationId"],
    ),
  ];

const byType = new Map(
  NOTIFICATION_TYPE_CATALOG.map((entry) => [entry.notificationType, entry]),
);

export function findNotificationTypeDefinition(
  notificationType: string,
): NotificationTypeDefinition | undefined {
  return byType.get(notificationType);
}
