import type { FeatureRouteConfig } from "@pantryloop/frontend/core/layout";
// i18n-used: shell.organizationsTitle
// i18n-used: shell.donationsTitle
// i18n-used: shell.marketplaceTitle
// i18n-used: shell.reservationsTitle
// i18n-used: shell.aiAssistanceTitle
// i18n-used: shell.fulfillmentTitle
// i18n-used: shell.deliveryOperationsTitle
// i18n-used: shell.notificationsTitle
// i18n-used: shell.impactTitle

/**
 * The same lazy feature registrations feed the route table and role-aware Shell navigation.
 * Self-service organization registration deliberately does not require an existing membership.
 */
export const APP_FEATURE_ROUTES: readonly FeatureRouteConfig[] = [
  {
    path: "organizations",
    titleKey: "shell.organizationsTitle",
    navLabelKey: "shell.organizationsTitle",
    iconToken: "organization",
    order: 10,
    loadChildren: () =>
      import("@pantryloop/frontend/features/organization").then(
        (m) => m.routes,
      ),
  },
  {
    path: "donations",
    titleKey: "shell.donationsTitle",
    navLabelKey: "shell.donationsTitle",
    iconToken: "donation",
    order: 20,
    roles: ["DONOR_ADMIN", "DONOR_STAFF"],
    requiresActiveOrganization: true,
    loadChildren: () =>
      import("@pantryloop/frontend/features/donation").then((m) => m.routes),
  },
  {
    path: "ai-assistance",
    titleKey: "shell.aiAssistanceTitle",
    navLabelKey: "shell.aiAssistanceTitle",
    iconToken: "ai",
    order: 25,
    roles: ["DONOR_ADMIN", "DONOR_STAFF"],
    requiresActiveOrganization: true,
    requiredOrganizationStatus: "VERIFIED",
    loadChildren: () =>
      import("@pantryloop/frontend/features/ai-assistance").then(
        (m) => m.routes,
      ),
  },
  {
    path: "marketplace",
    titleKey: "shell.marketplaceTitle",
    navLabelKey: "shell.marketplaceTitle",
    iconToken: "marketplace",
    order: 30,
    roles: ["NGO_ADMIN", "NGO_STAFF"],
    requiresActiveOrganization: true,
    requiredOrganizationStatus: "VERIFIED",
    loadChildren: () =>
      import("@pantryloop/frontend/features/marketplace").then((m) => m.routes),
  },
  {
    path: "reservations",
    titleKey: "shell.reservationsTitle",
    navLabelKey: "shell.reservationsTitle",
    iconToken: "reservation",
    order: 40,
    roles: ["DONOR_ADMIN", "DONOR_STAFF", "NGO_ADMIN", "NGO_STAFF"],
    requiresActiveOrganization: true,
    requiredOrganizationStatus: "VERIFIED",
    loadChildren: () =>
      import("@pantryloop/frontend/features/reservation").then((m) => m.routes),
  },
  {
    path: "fulfillment",
    titleKey: "shell.fulfillmentTitle",
    navLabelKey: "shell.fulfillmentTitle",
    iconToken: "fulfillment",
    order: 50,
    roles: [
      "DONOR_ADMIN",
      "DONOR_STAFF",
      "NGO_ADMIN",
      "NGO_STAFF",
      "DELIVERY_ADMIN",
      "DELIVERY_OPERATOR",
    ],
    requiresActiveOrganization: true,
    requiredOrganizationStatus: "VERIFIED",
    loadChildren: () =>
      import("@pantryloop/frontend/features/fulfillment").then(
        (m) => m.routes,
      ),
  },
  {
    path: "delivery-operations",
    titleKey: "shell.deliveryOperationsTitle",
    navLabelKey: "shell.deliveryOperationsTitle",
    iconToken: "delivery",
    order: 60,
    roles: ["DELIVERY_ADMIN", "DELIVERY_OPERATOR"],
    requiresActiveOrganization: true,
    requiredOrganizationStatus: "VERIFIED",
    loadChildren: () =>
      import("@pantryloop/frontend/features/delivery-operations").then(
        (m) => m.routes,
      ),
  },
  {
    path: "notifications",
    titleKey: "shell.notificationsTitle",
    navLabelKey: "shell.notificationsTitle",
    iconToken: "notification",
    order: 70,
    loadChildren: () =>
      import("@pantryloop/frontend/features/notifications").then(
        (m) => m.routes,
      ),
  },
  {
    path: "impact",
    titleKey: "shell.impactTitle",
    navLabelKey: "shell.impactTitle",
    iconToken: "impact",
    order: 80,
    loadChildren: () =>
      import("@pantryloop/frontend/features/impact").then((m) => m.routes),
  },
];
