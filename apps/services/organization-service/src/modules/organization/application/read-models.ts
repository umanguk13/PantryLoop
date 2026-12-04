/**
 * Internal_API read models (FR-060 to FR-065, SEC-005): Membership_Snapshot, membership check,
 * Eligibility_Snapshot and paged bulk snapshots.
 *
 * Every read runs in one transaction directly against the current rows, with no cache, so a
 * removed membership or a disabled account shows in the next call (FR-062, AC-010, AC-035).
 * Snapshots are built from allowlisted columns only: no legal name, contact, address or exact
 * coordinate can reach them (FR-063, PRV-001).
 *
 * `capabilities` (the codes of the current Capability_Set) is added beside `capabilityVersion`
 * because AC-026 requires capabilities in the snapshot. It is additive within v1.
 */
import { badRequest, notFound } from "@pantryloop/backend-common";
import type { OrganizationStatus } from "../domain/organization-status.ts";
import type {
  OrganizationRole,
  OrganizationType,
} from "../domain/role-compatibility.ts";
import type { GeoPoint } from "../domain/service-area.ts";
import type { OrganizationRepositories } from "../infrastructure/prisma/repositories.ts";
import type { ServiceAreaRecord } from "../infrastructure/prisma/service-area.repository.ts";
import type { OrganizationUnitOfWork } from "../infrastructure/prisma/unit-of-work.ts";
import { accountContextOf, type AccountContext } from "./manage-accounts.ts";

export const DEFAULT_SNAPSHOT_PAGE_SIZE = 100;
export const MAX_SNAPSHOT_PAGE_SIZE = 200;

export interface MembershipSnapshot extends AccountContext {
  readonly memberships: readonly {
    readonly organizationId: string;
    readonly organizationType: OrganizationType;
    readonly role: OrganizationRole;
    readonly organizationStatus: OrganizationStatus;
  }[];
}

export type ServiceAreaSummary =
  | {
      readonly id: string;
      readonly kind: "RADIUS";
      readonly center: GeoPoint;
      readonly radiusMeters: number;
    }
  | {
      readonly id: string;
      readonly kind: "POLYGON";
      readonly vertices: readonly GeoPoint[];
    };

export interface EligibilitySnapshot {
  readonly organizationId: string;
  readonly organizationType: OrganizationType;
  readonly status: OrganizationStatus;
  readonly aggregateVersion: number;
  readonly callerMembership?: {
    readonly role: OrganizationRole;
    readonly status: "ACTIVE";
  };
  /** 0 when no capability version exists yet. */
  readonly capabilityVersion: number;
  readonly capabilities: readonly string[];
  readonly serviceAreas: readonly ServiceAreaSummary[];
}

export interface MembershipCheck {
  readonly organizationId: string;
  readonly userId: string;
  readonly active: boolean;
  readonly role: OrganizationRole | null;
  readonly organizationStatus: OrganizationStatus | null;
}

export interface SnapshotPage {
  readonly items: readonly EligibilitySnapshot[];
  readonly nextCursor: string | null;
}

export interface ReadModelsDeps {
  readonly uow: OrganizationUnitOfWork<OrganizationRepositories>;
}

interface CursorPosition {
  readonly createdAt: Date;
  readonly id: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const invalidCursor = () =>
  badRequest("The request is not valid.", {
    issues: [{ field: "cursor", code: "invalid_cursor" }],
  });

/** Opaque to callers: base64url of `{ c: ISO timestamp, i: organization id }`. */
export function encodeSnapshotCursor(position: CursorPosition): string {
  return Buffer.from(
    JSON.stringify({ c: position.createdAt.toISOString(), i: position.id }),
    "utf8",
  ).toString("base64url");
}

/** Throws `VALIDATION_FAILED` for any malformed or tampered cursor. */
export function decodeSnapshotCursor(cursor: string): CursorPosition {
  if (!/^[A-Za-z0-9_-]{1,256}$/.test(cursor)) throw invalidCursor();
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    throw invalidCursor();
  }
  if (typeof parsed !== "object" || parsed === null) throw invalidCursor();
  const { c, i } = parsed as Record<string, unknown>;
  if (typeof c !== "string" || typeof i !== "string" || !UUID.test(i)) {
    throw invalidCursor();
  }
  const createdAt = new Date(c);
  if (Number.isNaN(createdAt.getTime()) || createdAt.toISOString() !== c) {
    throw invalidCursor();
  }
  return { createdAt, id: i.toLowerCase() };
}

/** Validates the page size. Absent means the default. */
export function parseSnapshotLimit(limit: unknown): number {
  if (limit === undefined) return DEFAULT_SNAPSHOT_PAGE_SIZE;
  const value =
    typeof limit === "string" && /^\d{1,6}$/.test(limit)
      ? Number(limit)
      : Number.NaN;
  if (!Number.isInteger(value) || value < 1 || value > MAX_SNAPSHOT_PAGE_SIZE) {
    throw badRequest("The request is not valid.", {
      issues: [{ field: "limit", code: "invalid_limit" }],
    });
  }
  return value;
}

function summarize(area: ServiceAreaRecord): ServiceAreaSummary {
  return area.kind === "RADIUS"
    ? {
        id: area.id,
        kind: "RADIUS",
        center: { lat: area.center.lat, lng: area.center.lng },
        radiusMeters: area.radiusMeters,
      }
    : { id: area.id, kind: "POLYGON", vertices: area.vertices };
}

export function createReadModels(deps: ReadModelsDeps) {
  /** FR-060, FR-061, FR-062. Always 200: an unknown user is an ACTIVE account with no memberships. */
  async function membershipSnapshot(
    userId: string,
  ): Promise<MembershipSnapshot> {
    return deps.uow.run(async ({ repositories }) => {
      const account = await accountContextOf(repositories, userId);
      const rows =
        await repositories.memberships.listActiveForCallerForInternal(userId);
      return {
        accountStatus: account.accountStatus,
        memberships: rows.map((row) => ({
          organizationId: row.organizationId,
          organizationType: row.organizationType,
          role: row.role,
          organizationStatus: row.organizationStatus,
        })),
        platformRoles: account.platformRoles,
      };
    });
  }

  /** FR-064. An unknown organization or user yields `active: false`, never an error. */
  async function membershipCheck(
    organizationId: string,
    userId: string,
  ): Promise<MembershipCheck> {
    return deps.uow.run(async ({ repositories }) => {
      const organization =
        await repositories.organizations.findByIdForInternal(organizationId);
      const role = await repositories.memberships.findRoleForInternal(
        organizationId,
        userId,
      );
      return {
        organizationId,
        userId,
        active: role !== null,
        role,
        organizationStatus: organization?.status ?? null,
      };
    });
  }

  /** FR-063. Throws `NOT_FOUND` for an unknown organization. `callerMembership` only when `userId` is given. */
  async function eligibilitySnapshot(
    organizationId: string,
    userId?: string,
  ): Promise<EligibilitySnapshot> {
    return deps.uow.run(async ({ repositories }) => {
      const organization =
        await repositories.organizations.findByIdForInternal(organizationId);
      if (organization === null)
        throw notFound("The organization was not found.");
      const capabilities =
        await repositories.capabilities.getLatestForInternal(organizationId);
      const areas =
        await repositories.serviceAreas.listActiveForOrganizationsForInternal([
          organizationId,
        ]);
      const role =
        userId === undefined
          ? null
          : await repositories.memberships.findRoleForInternal(
              organizationId,
              userId,
            );
      return {
        organizationId: organization.id,
        organizationType: organization.organizationType,
        status: organization.status,
        aggregateVersion: organization.aggregateVersion,
        ...(role === null
          ? {}
          : { callerMembership: { role, status: "ACTIVE" as const } }),
        capabilityVersion: capabilities?.version ?? 0,
        capabilities: capabilities === null ? [] : [...capabilities.codes],
        serviceAreas: areas.map(summarize),
      };
    });
  }

  /**
   * FR-065. Ordered by (created_at, id) ascending, which never changes after insert, so inserts
   * during a walk appear on a later page and no existing organization is skipped or repeated.
   * `nextCursor` is null on the last page.
   */
  async function listSnapshots(input: {
    readonly cursor?: string;
    readonly limit?: number;
  }): Promise<SnapshotPage> {
    const limit = input.limit ?? DEFAULT_SNAPSHOT_PAGE_SIZE;
    if (
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > MAX_SNAPSHOT_PAGE_SIZE
    ) {
      throw badRequest("The request is not valid.", {
        issues: [{ field: "limit", code: "invalid_limit" }],
      });
    }
    const after =
      input.cursor === undefined ? null : decodeSnapshotCursor(input.cursor);
    return deps.uow.run(async ({ repositories }) => {
      const fetched = await repositories.organizations.listPageAfterForInternal(
        after,
        limit + 1,
      );
      const page = fetched.slice(0, limit);
      const ids = page.map((organization) => organization.id);
      const capabilities =
        await repositories.capabilities.getLatestByOrganizationsForInternal(
          ids,
        );
      const areas =
        await repositories.serviceAreas.listActiveForOrganizationsForInternal(
          ids,
        );
      const areasByOrganization = new Map<string, ServiceAreaSummary[]>();
      for (const area of areas) {
        const list = areasByOrganization.get(area.organizationId) ?? [];
        list.push(summarize(area));
        areasByOrganization.set(area.organizationId, list);
      }
      const items = page.map((organization): EligibilitySnapshot => {
        const latest = capabilities.get(organization.id);
        return {
          organizationId: organization.id,
          organizationType: organization.organizationType,
          status: organization.status,
          aggregateVersion: organization.aggregateVersion,
          capabilityVersion: latest?.version ?? 0,
          capabilities: latest === undefined ? [] : [...latest.codes],
          serviceAreas: areasByOrganization.get(organization.id) ?? [],
        };
      });
      const last = page[page.length - 1];
      const nextCursor =
        fetched.length > limit && last !== undefined
          ? encodeSnapshotCursor({ createdAt: last.createdAt, id: last.id })
          : null;
      return { items, nextCursor };
    });
  }

  return {
    membershipSnapshot,
    membershipCheck,
    eligibilitySnapshot,
    listSnapshots,
  };
}

export type ReadModels = ReturnType<typeof createReadModels>;
