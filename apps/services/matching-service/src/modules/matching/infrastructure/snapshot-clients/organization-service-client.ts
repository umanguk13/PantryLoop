import { z } from "zod";
import {
  SnapshotSourceError,
  type SnapshotPage,
  type SnapshotSource,
} from "../../application/ports/snapshot-source.ts";
import type { ServiceAreaSummary } from "../../domain/snapshot-types.ts";
import type { NgoProjectionRecord } from "../prisma/ngo-projection.repository.ts";
import { getSnapshotJson, type SnapshotHttpOptions } from "./snapshot-http.ts";

/**
 * Client of the Organization service's paged bulk snapshot (task 8.1, FR-007):
 * `GET /internal/v1/organizations/snapshots` (PL-003, `organization:read-snapshot`, audience
 * `organization-service`). It exists in PL-003's OpenAPI and router. It was exercised here against a stubbed
 * HTTP layer only, not against a running organization-service.
 *
 * Only NGO organizations become projection rows. Donor and delivery-partner snapshots are counted as skipped.
 * The snapshot has no event time, so `sourceEventAt` is the time the page was read.
 */
export const ORGANIZATION_SNAPSHOTS_PATH =
  "/internal/v1/organizations/snapshots";
export const ORGANIZATION_SERVICE_AUDIENCE = "organization-service";
export const ORGANIZATION_SNAPSHOT_SCOPE = "organization:read-snapshot";

const geoPoint = z.object({ lat: z.number(), lng: z.number() });
const serviceArea = z.discriminatedUnion("kind", [
  z.object({
    id: z.uuid(),
    kind: z.literal("RADIUS"),
    center: geoPoint,
    radiusMeters: z.number(),
  }),
  z.object({
    id: z.uuid(),
    kind: z.literal("POLYGON"),
    vertices: z.array(geoPoint),
  }),
]);
const snapshot = z.object({
  organizationId: z.uuid(),
  organizationType: z.enum(["DONOR", "NGO", "DELIVERY_PARTNER"]),
  status: z.enum(["PENDING", "VERIFIED", "REJECTED", "SUSPENDED"]),
  aggregateVersion: z.number().int().min(1),
  capabilityVersion: z.number().int().min(0),
  capabilities: z.array(z.string()),
  serviceAreas: z.array(serviceArea),
});
const page = z.object({
  items: z.array(snapshot),
  nextCursor: z.string().min(1).nullable(),
});

function toServiceArea(area: z.infer<typeof serviceArea>): ServiceAreaSummary {
  return area.kind === "RADIUS"
    ? {
        kind: "RADIUS",
        centerLat: area.center.lat,
        centerLng: area.center.lng,
        radiusMeters: area.radiusMeters,
      }
    : { kind: "POLYGON", vertices: area.vertices };
}

export class OrganizationServiceClient implements SnapshotSource<NgoProjectionRecord> {
  private readonly options: SnapshotHttpOptions;
  private readonly now: () => Date;

  constructor(options: SnapshotHttpOptions & { readonly now?: () => Date }) {
    this.options = options;
    this.now = options.now ?? (() => new Date());
  }

  async fetchPage(
    cursor: string | null,
    limit: number,
  ): Promise<SnapshotPage<NgoProjectionRecord>> {
    const body = await getSnapshotJson(
      this.options,
      {
        path: ORGANIZATION_SNAPSHOTS_PATH,
        audience: ORGANIZATION_SERVICE_AUDIENCE,
        scope: ORGANIZATION_SNAPSHOT_SCOPE,
      },
      cursor,
      limit,
    );
    const parsed = page.safeParse(body);
    if (!parsed.success) {
      throw new SnapshotSourceError(
        "SNAPSHOT_SOURCE_INVALID",
        "The organization snapshot page does not match the contract",
      );
    }
    const sourceEventAt = this.now().toISOString();
    const items: NgoProjectionRecord[] = [];
    let skipped = 0;
    for (const item of parsed.data.items) {
      if (item.organizationType !== "NGO") {
        skipped += 1;
        continue;
      }
      items.push({
        organizationId: item.organizationId,
        aggregateVersion: item.aggregateVersion,
        sourceEventAt,
        organizationType: "NGO",
        verificationStatus: item.status,
        serviceAreas: item.serviceAreas.map(toServiceArea),
        capabilityCodes: item.capabilities,
        // 0 means no capability version exists yet (PL-003 contract).
        ...(item.capabilityVersion === 0
          ? {}
          : { capabilitySetVersion: item.capabilityVersion }),
      });
    }
    return { items, skipped, nextCursor: parsed.data.nextCursor };
  }
}
