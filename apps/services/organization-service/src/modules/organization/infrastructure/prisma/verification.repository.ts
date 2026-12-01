/**
 * Verification case and document repository (FR-070 to FR-079). One open case per organization is
 * enforced by a partial unique index. Document rows hold storage keys, never URLs.
 *
 * Reviewer reads and transitions work across organizations and carry no TenantScope, so they are
 * named `...ForInternal` and are reachable only from platform-admin routes.
 */
import type { TenantScope } from "../../domain/tenant-scope.ts";
import type { VerificationCaseStatus } from "../../domain/verification-case-status.ts";
import type { Db } from "./repository-support.ts";

export interface VerificationCaseRecord {
  readonly id: string;
  readonly organizationId: string;
  readonly attemptNumber: number;
  readonly status: VerificationCaseStatus;
  readonly reviewerUserId: string | null;
  readonly decisionReason: string | null;
  readonly createdAt: Date;
  readonly decidedAt: Date | null;
}

export interface VerificationDocumentRecord {
  readonly id: string;
  readonly verificationCaseId: string;
  readonly documentType: string;
  readonly storageKey: string;
  readonly contentType: string;
  readonly sizeBytes: number;
  readonly uploadedByUserId: string;
  readonly createdAt: Date;
}

export interface AddDocumentInput {
  readonly documentType: string;
  readonly storageKey: string;
  readonly contentType: string;
  readonly sizeBytes: number;
}

export interface CaseTransition {
  readonly status: VerificationCaseStatus;
  readonly reviewerUserId?: string | null;
  readonly decisionReason?: string | null;
  readonly decidedAt?: Date | null;
}

const CASE_SELECT = {
  id: true,
  organizationId: true,
  attemptNumber: true,
  status: true,
  reviewerUserId: true,
  decisionReason: true,
  createdAt: true,
  decidedAt: true,
} as const;

const DOCUMENT_SELECT = {
  id: true,
  verificationCaseId: true,
  documentType: true,
  storageKey: true,
  contentType: true,
  sizeBytes: true,
  uploadedByUserId: true,
  createdAt: true,
} as const;

const OPEN_STATUSES: readonly VerificationCaseStatus[] = [
  "DRAFT",
  "SUBMITTED",
  "IN_REVIEW",
];

function transitionData(next: CaseTransition) {
  return {
    status: next.status,
    ...(next.reviewerUserId !== undefined
      ? { reviewerUserId: next.reviewerUserId }
      : {}),
    ...(next.decisionReason !== undefined
      ? { decisionReason: next.decisionReason }
      : {}),
    ...(next.decidedAt !== undefined ? { decidedAt: next.decidedAt } : {}),
  };
}

export class VerificationRepository {
  private readonly db: Db;

  public constructor(db: Db) {
    this.db = db;
  }

  /** Opens a DRAFT case with the next attempt number. A unique violation means one is already open. */
  public async createCase(scope: TenantScope): Promise<VerificationCaseRecord> {
    const latest = await this.db.verificationCase.findFirst({
      where: { organizationId: scope.organizationId },
      orderBy: { attemptNumber: "desc" },
      select: { attemptNumber: true },
    });
    return this.db.verificationCase.create({
      data: {
        organizationId: scope.organizationId,
        attemptNumber: (latest?.attemptNumber ?? 0) + 1,
        status: "DRAFT",
      },
      select: CASE_SELECT,
    });
  }

  public async findOpenCase(
    scope: TenantScope,
  ): Promise<VerificationCaseRecord | null> {
    return this.db.verificationCase.findFirst({
      where: {
        organizationId: scope.organizationId,
        status: { in: [...OPEN_STATUSES] },
      },
      select: CASE_SELECT,
    });
  }

  public async findCaseById(
    scope: TenantScope,
    caseId: string,
  ): Promise<VerificationCaseRecord | null> {
    return this.db.verificationCase.findFirst({
      where: { id: caseId, organizationId: scope.organizationId },
      select: CASE_SELECT,
    });
  }

  public async listCases(
    scope: TenantScope,
  ): Promise<readonly VerificationCaseRecord[]> {
    return this.db.verificationCase.findMany({
      where: { organizationId: scope.organizationId },
      orderBy: { attemptNumber: "desc" },
      select: CASE_SELECT,
    });
  }

  /** Applicant transition (submit). Compare-and-set on the current status; false when it moved. */
  public async transitionCase(
    scope: TenantScope,
    caseId: string,
    expectedStatus: VerificationCaseStatus,
    next: CaseTransition,
  ): Promise<boolean> {
    const result = await this.db.verificationCase.updateMany({
      where: {
        id: caseId,
        organizationId: scope.organizationId,
        status: expectedStatus,
      },
      data: transitionData(next),
    });
    return result.count === 1;
  }

  public async addDocument(
    scope: TenantScope,
    caseId: string,
    input: AddDocumentInput,
  ): Promise<VerificationDocumentRecord | null> {
    const owned = await this.findCaseById(scope, caseId);
    if (owned === null) {
      return null;
    }
    return this.db.verificationDocument.create({
      data: {
        verificationCaseId: caseId,
        documentType: input.documentType,
        storageKey: input.storageKey,
        contentType: input.contentType,
        sizeBytes: input.sizeBytes,
        uploadedByUserId: scope.callerUserId,
      },
      select: DOCUMENT_SELECT,
    });
  }

  public async listDocuments(
    scope: TenantScope,
    caseId: string,
  ): Promise<readonly VerificationDocumentRecord[]> {
    return this.db.verificationDocument.findMany({
      where: {
        verificationCaseId: caseId,
        deletedAt: null,
        verificationCase: { organizationId: scope.organizationId },
      },
      orderBy: { createdAt: "asc" },
      select: DOCUMENT_SELECT,
    });
  }

  public async findDocument(
    scope: TenantScope,
    caseId: string,
    documentId: string,
  ): Promise<VerificationDocumentRecord | null> {
    return this.db.verificationDocument.findFirst({
      where: {
        id: documentId,
        verificationCaseId: caseId,
        deletedAt: null,
        verificationCase: { organizationId: scope.organizationId },
      },
      select: DOCUMENT_SELECT,
    });
  }

  public async softDeleteDocument(
    scope: TenantScope,
    caseId: string,
    documentId: string,
    deletedAt: Date,
  ): Promise<boolean> {
    const result = await this.db.verificationDocument.updateMany({
      where: {
        id: documentId,
        verificationCaseId: caseId,
        deletedAt: null,
        verificationCase: { organizationId: scope.organizationId },
      },
      data: { deletedAt },
    });
    return result.count === 1;
  }

  /** Reviewer queue: SUBMITTED and IN_REVIEW cases, oldest first. */
  public async listQueueForInternal(
    limit: number,
    offset: number,
  ): Promise<readonly VerificationCaseRecord[]> {
    return this.db.verificationCase.findMany({
      where: { status: { in: ["SUBMITTED", "IN_REVIEW"] } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: Math.max(1, Math.min(200, Math.trunc(limit))),
      skip: Math.max(0, Math.trunc(offset)),
      select: CASE_SELECT,
    });
  }

  /**
   * Keyset page of the reviewer queue: `SUBMITTED` and `IN_REVIEW`, ordered by `(createdAt, id)`
   * ascending, which is total and stable. Returns up to `limit + 1` rows so the caller can tell
   * whether a next page exists.
   */
  public async listQueuePageForInternal(
    limit: number,
    after?: { readonly createdAt: Date; readonly id: string },
  ): Promise<readonly VerificationCaseRecord[]> {
    return this.db.verificationCase.findMany({
      where: {
        status: { in: ["SUBMITTED", "IN_REVIEW"] },
        ...(after === undefined
          ? {}
          : {
              OR: [
                { createdAt: { gt: after.createdAt } },
                { createdAt: after.createdAt, id: { gt: after.id } },
              ],
            }),
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: Math.max(1, Math.trunc(limit)) + 1,
      select: CASE_SELECT,
    });
  }

  public async findCaseByIdForInternal(
    caseId: string,
  ): Promise<VerificationCaseRecord | null> {
    return this.db.verificationCase.findFirst({
      where: { id: caseId },
      select: CASE_SELECT,
    });
  }

  public async listDocumentsForInternal(
    caseId: string,
  ): Promise<readonly VerificationDocumentRecord[]> {
    return this.db.verificationDocument.findMany({
      where: { verificationCaseId: caseId, deletedAt: null },
      orderBy: { createdAt: "asc" },
      select: DOCUMENT_SELECT,
    });
  }

  /** Reviewer transition (start review, approve, reject). Compare-and-set on the current status. */
  public async transitionCaseForInternal(
    caseId: string,
    expectedStatus: VerificationCaseStatus,
    next: CaseTransition,
  ): Promise<boolean> {
    const result = await this.db.verificationCase.updateMany({
      where: { id: caseId, status: expectedStatus },
      data: transitionData(next),
    });
    return result.count === 1;
  }
}
