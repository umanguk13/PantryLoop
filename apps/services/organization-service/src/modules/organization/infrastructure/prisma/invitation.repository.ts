/**
 * Invitation repository (FR-044 to FR-049, SEC-006). Only the keyed code hash is stored.
 *
 * `findByCodeHashForInternal` serves acceptance: the acceptor is not a member yet, so no
 * TenantScope exists. It selects by hash, and callers must keep failure responses uniform
 * (INVITATION_INVALID) so existence cannot be probed.
 */
import { Prisma } from "../../../../generated/prisma/client.ts";
import type { InvitationStatus } from "../../domain/invitation-status.ts";
import type { OrganizationRole } from "../../domain/role-compatibility.ts";
import type { TenantScope } from "../../domain/tenant-scope.ts";
import type { Db } from "./repository-support.ts";

export interface InvitationRecord {
  readonly id: string;
  readonly organizationId: string;
  readonly role: OrganizationRole;
  readonly status: InvitationStatus;
  readonly createdByUserId: string;
  readonly expiresAt: Date;
  readonly acceptedByUserId: string | null;
  readonly createdAt: Date;
}

/** Same as the record plus the hash, for the acceptance path only. */
export interface InvitationWithHash extends InvitationRecord {
  readonly codeHash: string;
}

export interface CreateInvitationInput {
  readonly role: OrganizationRole;
  readonly codeHash: string;
  readonly expiresAt: Date;
}

const SELECT = {
  id: true,
  organizationId: true,
  role: true,
  status: true,
  createdByUserId: true,
  expiresAt: true,
  acceptedByUserId: true,
  createdAt: true,
} as const;

export class InvitationRepository {
  private readonly db: Db;

  public constructor(db: Db) {
    this.db = db;
  }

  public async create(
    scope: TenantScope,
    input: CreateInvitationInput,
  ): Promise<InvitationRecord> {
    return this.db.invitation.create({
      data: {
        organizationId: scope.organizationId,
        role: input.role,
        codeHash: input.codeHash,
        expiresAt: input.expiresAt,
        createdByUserId: scope.callerUserId,
        status: "PENDING",
      },
      select: SELECT,
    });
  }

  public async findById(
    scope: TenantScope,
    invitationId: string,
  ): Promise<InvitationRecord | null> {
    return this.db.invitation.findFirst({
      where: { id: invitationId, organizationId: scope.organizationId },
      select: SELECT,
    });
  }

  public async list(
    scope: TenantScope,
    status?: InvitationStatus,
  ): Promise<readonly InvitationRecord[]> {
    return this.db.invitation.findMany({
      where: {
        organizationId: scope.organizationId,
        ...(status !== undefined ? { status } : {}),
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: SELECT,
    });
  }

  /** PENDING to REVOKED. Returns false when the invitation is not PENDING in this tenant. */
  public async revoke(
    scope: TenantScope,
    invitationId: string,
  ): Promise<boolean> {
    const result = await this.db.invitation.updateMany({
      where: {
        id: invitationId,
        organizationId: scope.organizationId,
        status: "PENDING",
      },
      data: { status: "REVOKED" },
    });
    return result.count === 1;
  }

  /** Acceptance path. Selects by the keyed hash only. */
  public async findByCodeHashForInternal(
    codeHash: string,
  ): Promise<InvitationWithHash | null> {
    return this.db.invitation.findFirst({
      where: { codeHash },
      select: { ...SELECT, codeHash: true },
    });
  }

  /** PENDING to ACCEPTED, once. Returns false when another request already used the invitation. */
  public async markAcceptedForInternal(
    invitationId: string,
    acceptedByUserId: string,
  ): Promise<boolean> {
    const result = await this.db.invitation.updateMany({
      where: { id: invitationId, status: "PENDING" },
      data: { status: "ACCEPTED", acceptedByUserId },
    });
    return result.count === 1;
  }

  /** PENDING to EXPIRED for one invitation found expired on lookup. */
  public async markExpiredForInternal(invitationId: string): Promise<boolean> {
    const result = await this.db.invitation.updateMany({
      where: { id: invitationId, status: "PENDING" },
      data: { status: "EXPIRED" },
    });
    return result.count === 1;
  }

  /**
   * Row lock on one invitation (`FOR UPDATE`) with its current status and expiry. Acceptance takes
   * it so two concurrent acceptances of one code run one after the other (FR-050). Null when gone.
   */
  public async lockByIdForInternal(
    invitationId: string,
  ): Promise<{ status: InvitationStatus; expiresAt: Date } | null> {
    const rows = await this.db.$queryRaw<
      Array<{ status: InvitationStatus; expires_at: Date }>
    >(Prisma.sql`
      SELECT "status"::text AS "status", "expires_at" AS "expires_at"
      FROM "invitation"
      WHERE "id" = ${invitationId}::uuid
      FOR UPDATE`);
    const row = rows[0];
    return row === undefined
      ? null
      : { status: row.status, expiresAt: new Date(row.expires_at) };
  }

  /**
   * Failed acceptance attempts of one user since `since` (SEC-007). Failed attempts are recorded
   * as `invitation.accept` audit events with outcome FAILURE, so no new table is needed.
   */
  public async countFailedAcceptsForInternal(
    userId: string,
    since: Date,
  ): Promise<number> {
    return this.db.auditEvent.count({
      where: {
        actor: userId,
        action: "invitation.accept",
        outcome: "FAILURE",
        occurredAt: { gte: since },
      },
    });
  }

  /** Background sweep. Returns the number of invitations expired. */
  public async expireDueForInternal(now: Date): Promise<number> {
    const result = await this.db.invitation.updateMany({
      where: { status: "PENDING", expiresAt: { lte: now } },
      data: { status: "EXPIRED" },
    });
    return result.count;
  }
}
