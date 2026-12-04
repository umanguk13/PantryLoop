export interface Actor {
  readonly userId: string;
  readonly platformAdmin: boolean;
}

export interface Membership {
  readonly organizationId: string;
  readonly role: string;
  readonly status: "ACTIVE" | "REMOVED" | "INVITED";
  readonly organizationStatus: string;
  readonly organizationType: string;
}

export interface DonationSnapshot {
  readonly donationId: string;
  readonly donorOrganizationId: string;
  readonly quantity: string;
  readonly unitCode: string;
  readonly aggregateVersion: number;
  readonly foodSummary?: string;
  readonly pickupLocality?: string;
  readonly collectionDeadline?: string;
}

export interface ReservationSnapshot {
  readonly reservationId: string;
  readonly donationId: string;
  readonly ngoOrganizationId: string;
  readonly donorOrganizationId: string;
  readonly fulfillmentMode: "NGO_SELF_PICKUP" | "DELIVERY_PARTNER";
  readonly status: string;
  readonly aggregateVersion: number;
}

export interface OwnerClients {
  account(userId: string): Promise<{ active: boolean; platformAdmin: boolean }>;
  memberships(userId: string): Promise<readonly Membership[]>;
  donation(id: string): Promise<DonationSnapshot>;
  reservation(donationId: string): Promise<ReservationSnapshot | null>;
  privatePickup(donationId: string, grantId: string): Promise<unknown>;
  privateDropoff(organizationId: string, grantId: string): Promise<unknown>;
}
