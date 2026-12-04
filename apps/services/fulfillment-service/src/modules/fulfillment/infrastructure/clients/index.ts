import {
  getCorrelationId,
  ServiceIdentitySigner,
} from "@pantryloop/backend-common";
import { z } from "zod";
import type { ServiceConfig } from "../../../../config/config.ts";
import { upstreamUnavailable } from "../../presentation/errors.ts";
import type {
  DonationSnapshot,
  Membership,
  OwnerClients,
  ReservationSnapshot,
} from "./ports.ts";

const text = z.string().min(1);
const accountSchema = z.object({
  accountStatus: z.enum(["ACTIVE", "DISABLED"]),
  platformRoles: z.array(z.literal("PLATFORM_ADMIN")),
  memberships: z.array(
    z.object({
      organizationId: text,
      organizationType: text,
      role: text,
      organizationStatus: text,
    }),
  ),
});
const donationSchema = z.object({
  id: text,
  donorOrganizationId: text,
  currentQuantity: z.number().finite().positive(),
  currentUnitCode: text,
  version: z.number().int().nonnegative(),
  foodName: text.optional(),
  publicLocation: z
    .object({ localityLabel: z.string().nullable() })
    .nullable()
    .optional(),
  collectionDeadlineAt: z.iso.datetime({ offset: true }).nullable().optional(),
});
const reservationSchema = z.object({
  reservationId: text,
  ngoOrganizationId: text,
  fulfillmentMode: z.enum(["NGO_SELF_PICKUP", "DELIVERY_PARTNER"]),
  status: text,
  aggregateVersion: z.number().int().nonnegative(),
});
const pickupSchema = z.object({
  donationId: text,
  exactAddress: text,
  exactLat: z.number().finite(),
  exactLng: z.number().finite(),
  pickupInstructions: z.string().nullable(),
});

export interface OwnerClientOptions {
  readonly allowPrivateLocation?: boolean;
  readonly fetchImpl?: typeof fetch;
}

export function createOwnerClients(
  config: ServiceConfig,
  options: OwnerClientOptions = {},
): OwnerClients {
  const signer =
    config.SERVICE_IDENTITY_PRIVATE_KEY === undefined
      ? undefined
      : new ServiceIdentitySigner({
          privateKeyPem: config.SERVICE_IDENTITY_PRIVATE_KEY,
        });
  const fetchImpl = options.fetchImpl ?? fetch;
  async function get<T>(
    base: string | undefined,
    audience: string | undefined,
    path: string,
    scope: string,
    schema: z.ZodType<T>,
    allow404 = false,
  ): Promise<T | null> {
    try {
      if (!base || !audience || !signer || !config.INTERNAL_TOKEN_TTL_SECONDS)
        throw new Error();
      const token = await signer.sign(
        { caller: "fulfillment-service", audience, scopes: [scope] },
        config.INTERNAL_TOKEN_TTL_SECONDS,
      );
      const correlation = getCorrelationId();
      const response = await fetchImpl(`${base.replace(/\/+$/, "")}${path}`, {
        headers: {
          authorization: `Bearer ${token}`,
          accept: "application/json",
          ...(correlation ? { "x-correlation-id": correlation } : {}),
        },
        signal: AbortSignal.timeout(5000),
        redirect: "error",
      });
      if (allow404 && response.status === 404) return null;
      if (!response.ok) throw new Error();
      return schema.parse(await response.json());
    } catch {
      throw upstreamUnavailable();
    }
  }
  async function accountSnapshot(userId: string) {
    const result = await get(
      config.ORGANIZATION_SERVICE_URL,
      config.FULFILLMENT_ORGANIZATION_TOKEN_AUDIENCE,
      `/internal/v1/users/${encodeURIComponent(userId)}/membership-snapshot`,
      "organization:read-membership",
      accountSchema,
    );
    if (!result) throw upstreamUnavailable();
    return result;
  }
  async function donation(id: string): Promise<DonationSnapshot> {
    const value = await get(
      config.DONATION_SERVICE_URL,
      config.FULFILLMENT_DONATION_TOKEN_AUDIENCE,
      `/internal/v1/donations/${encodeURIComponent(id)}/snapshot`,
      "donation:read-snapshot",
      donationSchema,
    );
    if (!value || value.id.toLowerCase() !== id.toLowerCase())
      throw upstreamUnavailable();
    return {
      donationId: value.id,
      donorOrganizationId: value.donorOrganizationId,
      quantity: String(value.currentQuantity),
      unitCode: value.currentUnitCode,
      aggregateVersion: value.version,
      ...(value.foodName ? { foodSummary: value.foodName } : {}),
      ...(value.publicLocation?.localityLabel
        ? { pickupLocality: value.publicLocation.localityLabel }
        : {}),
      ...(value.collectionDeadlineAt
        ? { collectionDeadline: value.collectionDeadlineAt }
        : {}),
    };
  }
  return {
    async account(userId) {
      const value = await accountSnapshot(userId);
      return {
        active: value.accountStatus === "ACTIVE",
        platformAdmin: value.platformRoles.includes("PLATFORM_ADMIN"),
      };
    },
    async memberships(userId) {
      const value = await accountSnapshot(userId);
      return value.memberships.map((member): Membership => ({
        ...member,
        status: "ACTIVE",
      }));
    },
    donation,
    async reservation(donationId) {
      const value = await get(
        config.RESERVATION_SERVICE_URL,
        config.FULFILLMENT_RESERVATION_TOKEN_AUDIENCE,
        `/internal/v1/reservations/${encodeURIComponent(donationId)}/active`,
        "reservation:read-snapshot",
        reservationSchema,
        true,
      );
      if (!value) return null;
      const owner = await donation(donationId);
      return {
        ...value,
        donationId,
        donorOrganizationId: owner.donorOrganizationId,
      };
    },
    async privatePickup(donationId, grantId) {
      if (options.allowPrivateLocation !== true) throw upstreamUnavailable();
      const value = await get(
        config.DONATION_SERVICE_URL,
        config.FULFILLMENT_DONATION_TOKEN_AUDIENCE,
        `/internal/v1/donations/${encodeURIComponent(donationId)}/private-location?purposeRef=${encodeURIComponent(grantId)}`,
        "location:read-private",
        pickupSchema,
      );
      if (!value || value.donationId.toLowerCase() !== donationId.toLowerCase())
        throw upstreamUnavailable();
      return value;
    },
    async privateDropoff() {
      // Organization's route requires a locationId; the port has no authoritative selector.
      throw upstreamUnavailable();
    },
  };
}

export class StubOwnerClients implements OwnerClients {
  readonly accounts = new Map<
    string,
    { active: boolean; platformAdmin: boolean }
  >();
  readonly membershipMap = new Map<string, readonly Membership[]>();
  readonly donations = new Map<string, DonationSnapshot>();
  readonly reservations = new Map<string, ReservationSnapshot>();
  readonly pickups = new Map<string, unknown>();
  readonly dropoffs = new Map<string, unknown>();

  async account(userId: string) {
    return this.accounts.get(userId) ?? { active: false, platformAdmin: false };
  }
  async memberships(userId: string) {
    return this.membershipMap.get(userId) ?? [];
  }
  async donation(id: string) {
    const result = this.donations.get(id);
    if (!result) throw upstreamUnavailable();
    return result;
  }
  async reservation(id: string) {
    return this.reservations.get(id) ?? null;
  }
  async privatePickup(id: string) {
    if (!this.pickups.has(id)) throw upstreamUnavailable();
    return this.pickups.get(id);
  }
  async privateDropoff(id: string) {
    if (!this.dropoffs.has(id)) throw upstreamUnavailable();
    return this.dropoffs.get(id);
  }
}
