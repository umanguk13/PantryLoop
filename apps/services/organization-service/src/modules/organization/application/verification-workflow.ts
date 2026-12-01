/**
 * Verification workflow, part 1: cases and documents (FR-070 to FR-073, FR-090, PRV-004, FS-018,
 * FS-028). Submission, review and decisions are added by task 10.2 in this same module.
 *
 * Open case: the next attempt number, allowed only while the Organization is PENDING with no open
 * case, or REJECTED (FR-070). One transaction.
 *
 * Upload order, so nothing is stored for a bad request:
 *   1. policy values (FR-073): allowed content types and maximum size, unset gives
 *      `POLICY_NOT_CONFIGURED` with no side effect
 *   2. case exists in the tenant and is DRAFT
 *   3. declared type allowed, size within limit, magic bytes match the declared type (FR-072)
 *   4. image sanitizing (EXIF and GPS removal, PRV-004). The original is never stored
 *   5. object written to the private bucket under a random key, then one transaction inserts the
 *      metadata row and the Audit_Event
 *   6. if step 5 fails after the object was written, the object is deleted (FS-028)
 *
 * The database holds only metadata: type code, content type, size and storage key. File names are
 * never read or stored (PRV-006). Delete is allowed for DRAFT cases only (FR-090): the metadata row
 * is marked deleted in a transaction, then the object is removed.
 *
 * Unset policy values are never defaulted (OD-01, A-08).
 */
import { randomUUID } from "node:crypto";
import {
  AppError,
  badRequest,
  forbidden,
  notFound,
} from "@pantryloop/backend-common";
import {
  buildOrganizationRejected,
  buildOrganizationVerified,
  buildVerificationSubmitted,
} from "../../../messaging/events.ts";
import { isInvalidTransition } from "../domain/invalid-transition.ts";
import {
  nextOrganizationStatus,
  type OrganizationStatus,
} from "../domain/organization-status.ts";
import type { TenantScope } from "../domain/tenant-scope.ts";
import {
  nextCaseStatus,
  type VerificationCaseStatus,
} from "../domain/verification-case-status.ts";
import { lockOrganizationForUpdate } from "../infrastructure/prisma/organization-lock.ts";
import {
  lockVerificationCaseForUpdate,
  type LockedVerificationCase,
} from "../infrastructure/prisma/verification-case-lock.ts";
import {
  DEFAULT_AUDIT_LIST_DEFAULT_LIMIT,
  DEFAULT_AUDIT_LIST_MAX_LIMIT,
  decodeAuditCursor,
  encodeAuditCursor,
} from "./audit-history.ts";
import { validateStatusReason } from "./manage-organization-status.ts";
import {
  VERIFICATION_DOCUMENTS_BUCKET,
  type DocumentStoragePort,
} from "../infrastructure/storage/document-storage.ts";
import {
  ImageSanitizationError,
  isSanitizableImageType,
  type ImageSanitizerPort,
} from "../infrastructure/storage/image-sanitizer.ts";
import type { OrganizationPolicyConfig } from "../infrastructure/policy/policy-config.ts";
import type { OrganizationRepositories } from "../infrastructure/prisma/repositories.ts";
import type { OrganizationUnitOfWork } from "../infrastructure/prisma/unit-of-work.ts";
import {
  documentRejected,
  invalidStateTransition,
  organizationSuspended,
  policyNotConfigured,
  storageUnavailable,
  verificationRequirementsNotMet,
} from "../presentation/errors.ts";

export interface VerificationWorkflowDeps {
  readonly uow: OrganizationUnitOfWork<OrganizationRepositories>;
  readonly storage: DocumentStoragePort;
  readonly sanitizer: ImageSanitizerPort;
  /** Read at call time so a policy change needs no restart. Unset fields fail closed. */
  readonly policy: () => OrganizationPolicyConfig;
  readonly newId?: () => string;
  readonly now?: () => Date;
  /**
   * Called with the storage key (never a URL) when an object could not be removed after a failed
   * commit or after a delete. Lets the caller log it for cleanup. Must not throw.
   */
  readonly onStorageCleanupFailure?: (key: string) => void;
}

export interface OpenCaseInput {
  readonly scope: TenantScope;
  readonly correlationId: string;
}
export interface OpenedCase {
  readonly id: string;
  readonly attemptNumber: number;
  readonly status: "DRAFT";
  readonly createdAt: Date;
}

export interface UploadDocumentInput {
  readonly scope: TenantScope;
  readonly caseId: string;
  /** Document type code from the OD-01 reference data. */
  readonly documentType: string;
  /** Content type the client declared for the file part. */
  readonly declaredContentType: string;
  readonly bytes: Buffer;
  readonly correlationId: string;
}
export interface UploadedDocument {
  readonly id: string;
  readonly verificationCaseId: string;
  readonly documentType: string;
  readonly contentType: string;
  /** Size of the stored (sanitized) file. */
  readonly sizeBytes: number;
  readonly createdAt: Date;
}

export interface DeleteDocumentInput {
  readonly scope: TenantScope;
  readonly caseId: string;
  readonly documentId: string;
  readonly correlationId: string;
}

export interface SubmitCaseInput {
  readonly scope: TenantScope;
  readonly caseId: string;
  readonly correlationId: string;
}

/** Reviewer actions carry the verified Platform_Admin identity, never a tenant scope (FR-102). */
export interface ReviewActionInput {
  readonly actorUserId: string;
  readonly caseId: string;
  readonly correlationId: string;
}
export interface RejectCaseInput extends ReviewActionInput {
  /** Untrusted. Stored, never emitted. */
  readonly reason: unknown;
}

export interface ReviewQueueInput {
  readonly limit?: number | undefined;
  readonly cursor?: string | undefined;
}

/** Case fields every reader may see. */
export interface VerificationCaseView {
  readonly id: string;
  readonly organizationId: string;
  readonly attemptNumber: number;
  readonly status: VerificationCaseStatus;
  readonly reviewerUserId: string | null;
  readonly createdAt: string;
  readonly decidedAt: string | null;
}
/** FR-087: the decision reason is for Admin_Role members and Platform_Admins only. */
export interface VerificationCaseDetailView extends VerificationCaseView {
  readonly decisionReason: string | null;
}
export interface ReviewQueuePage {
  readonly items: readonly VerificationCaseView[];
  readonly nextCursor: string | null;
}
export interface CaseActionResult {
  readonly caseId: string;
  readonly organizationId: string;
  readonly status: VerificationCaseStatus;
  readonly organizationStatus: OrganizationStatus;
  readonly aggregateVersion: number;
}

export const payloadTooLarge = (): AppError =>
  new AppError(413, "PAYLOAD_TOO_LARGE", "The document is too large.");

/** Signatures of the types a verification document may have. */
export function detectContentType(bytes: Buffer): string | null {
  if (
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  ) {
    return "image/jpeg";
  }
  if (
    bytes.length >= 8 &&
    bytes
      .subarray(0, 8)
      .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return "image/png";
  }
  if (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString("latin1") === "RIFF" &&
    bytes.subarray(8, 12).toString("latin1") === "WEBP"
  ) {
    return "image/webp";
  }
  if (
    bytes.length >= 5 &&
    bytes.subarray(0, 5).toString("latin1") === "%PDF-"
  ) {
    return "application/pdf";
  }
  return null;
}

/** `image/JPEG; charset=x` becomes `image/jpeg`. */
export function normalizeContentType(value: string): string {
  return (value.split(";")[0] ?? "").trim().toLowerCase();
}

interface UploadPolicy {
  readonly allowedContentTypes: readonly string[];
  readonly maxBytes: number;
}

function hasCode(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === code
  );
}

export function createVerificationWorkflow(deps: VerificationWorkflowDeps) {
  const newId = deps.newId ?? randomUUID;

  /** FR-073. Throws `POLICY_NOT_CONFIGURED` when either value is missing or unusable. */
  function uploadPolicy(): UploadPolicy {
    const policy = deps.policy();
    const types = policy.verificationAllowedContentTypes;
    const max = policy.verificationMaxDocumentBytes;
    if (
      types === undefined ||
      max === undefined ||
      !Number.isSafeInteger(max) ||
      max <= 0
    ) {
      throw policyNotConfigured();
    }
    return {
      allowedContentTypes: types.map(normalizeContentType),
      maxBytes: max,
    };
  }

  function cleanupFailed(key: string): void {
    try {
      deps.onStorageCleanupFailure?.(key);
    } catch {
      // The hook is advisory; it must not mask the original outcome.
    }
  }

  async function openCase(input: OpenCaseInput): Promise<OpenedCase> {
    const { scope } = input;
    try {
      return await deps.uow.run(async ({ repositories }) => {
        const org = await repositories.organizations.findById(scope);
        if (org === null) throw notFound();
        if (org.status === "SUSPENDED") throw organizationSuspended();
        // VERIFIED has nothing to verify. PENDING and REJECTED may open a case.
        if (org.status !== "PENDING" && org.status !== "REJECTED") {
          throw invalidStateTransition();
        }
        if ((await repositories.verifications.findOpenCase(scope)) !== null) {
          throw invalidStateTransition();
        }
        const created = await repositories.verifications.createCase(scope);
        return {
          id: created.id,
          attemptNumber: created.attemptNumber,
          status: "DRAFT" as const,
          createdAt: created.createdAt,
        };
      });
    } catch (error) {
      // Two concurrent opens: the partial unique index lets exactly one win.
      if (hasCode(error, "P2002")) throw invalidStateTransition();
      throw error;
    }
  }

  /** The configured maximum size for the route to cap its read (FR-073). */
  function maxUploadBytes(): number {
    return uploadPolicy().maxBytes;
  }

  async function uploadDocument(
    input: UploadDocumentInput,
  ): Promise<UploadedDocument> {
    const { scope, caseId } = input;
    const policy = uploadPolicy();

    // Case and organization type are read first: a wrong state stores nothing.
    const context = await deps.uow.run(async ({ repositories }) => {
      const org = await repositories.organizations.findById(scope);
      if (org === null) throw notFound();
      const found = await repositories.verifications.findCaseById(
        scope,
        caseId,
      );
      if (found === null) throw notFound();
      if (found.status !== "DRAFT") throw invalidStateTransition();
      return { organizationType: org.organizationType };
    });

    const required =
      deps.policy().verificationDocumentRequirements?.[
        context.organizationType
      ];
    if (required !== undefined && !required.includes(input.documentType)) {
      throw documentRejected();
    }

    const declared = normalizeContentType(input.declaredContentType);
    if (!policy.allowedContentTypes.includes(declared)) {
      throw documentRejected();
    }
    if (input.bytes.length > policy.maxBytes) throw payloadTooLarge();
    if (input.bytes.length === 0) throw documentRejected();
    if (detectContentType(input.bytes) !== declared) throw documentRejected();

    let stored = input.bytes;
    if (isSanitizableImageType(declared)) {
      try {
        stored = await deps.sanitizer.sanitize(input.bytes, declared);
      } catch (error) {
        if (error instanceof ImageSanitizationError) throw documentRejected();
        throw error;
      }
    }

    const key = `${scope.organizationId}/${caseId}/${newId()}`;
    try {
      await deps.storage.upload(
        VERIFICATION_DOCUMENTS_BUCKET,
        key,
        stored,
        declared,
      );
    } catch {
      await compensate(key);
      throw storageUnavailable();
    }

    try {
      return await deps.uow.run(async ({ repositories, audit }) => {
        // Re-checked inside the commit: the case may have been submitted since the read above.
        const current = await repositories.verifications.findCaseById(
          scope,
          caseId,
        );
        if (current === null) throw notFound();
        if (current.status !== "DRAFT") throw invalidStateTransition();
        const row = await repositories.verifications.addDocument(
          scope,
          caseId,
          {
            documentType: input.documentType,
            storageKey: key,
            contentType: declared,
            sizeBytes: stored.length,
          },
        );
        if (row === null) throw notFound();
        await audit.record({
          actor: scope.callerUserId,
          action: "document.upload",
          resource: `verification_case:${caseId}`,
          outcome: "SUCCESS",
          correlationId: input.correlationId,
          metadata: {
            organizationId: scope.organizationId,
            documentId: row.id,
            verificationCaseId: caseId,
          },
        });
        return {
          id: row.id,
          verificationCaseId: row.verificationCaseId,
          documentType: row.documentType,
          contentType: row.contentType,
          sizeBytes: row.sizeBytes,
          createdAt: row.createdAt,
        };
      });
    } catch (error) {
      // FS-028: the object exists but the metadata did not commit.
      await compensate(key);
      throw error;
    }
  }

  async function compensate(key: string): Promise<void> {
    try {
      await deps.storage.delete(VERIFICATION_DOCUMENTS_BUCKET, key);
    } catch {
      cleanupFailed(key);
    }
  }

  async function deleteDocument(input: DeleteDocumentInput): Promise<void> {
    const { scope, caseId, documentId } = input;
    const key = await deps.uow.run(async ({ repositories, audit }) => {
      const found = await repositories.verifications.findCaseById(
        scope,
        caseId,
      );
      if (found === null) throw notFound();
      const document = await repositories.verifications.findDocument(
        scope,
        caseId,
        documentId,
      );
      if (document === null) throw notFound();
      // FR-090: documents of SUBMITTED and later cases are not deletable.
      if (found.status !== "DRAFT") throw invalidStateTransition();
      const marked = await repositories.verifications.softDeleteDocument(
        scope,
        caseId,
        documentId,
        new Date(),
      );
      if (!marked) throw notFound();
      await audit.record({
        actor: scope.callerUserId,
        action: "document.delete",
        resource: `verification_document:${documentId}`,
        outcome: "SUCCESS",
        correlationId: input.correlationId,
        metadata: { organizationId: scope.organizationId },
      });
      return document.storageKey;
    });
    // After commit. A failure leaves an unreferenced private object, reported for cleanup.
    await compensate(key);
  }

  const now = deps.now ?? (() => new Date());

  function eventContext(correlationId: string) {
    return {
      eventId: newId(),
      occurredAt: now().toISOString(),
      correlationId,
      causationId: null,
    };
  }

  const toView = (row: {
    id: string;
    organizationId: string;
    attemptNumber: number;
    status: VerificationCaseStatus;
    reviewerUserId: string | null;
    createdAt: Date;
    decidedAt: Date | null;
  }): VerificationCaseView => ({
    id: row.id,
    organizationId: row.organizationId,
    attemptNumber: row.attemptNumber,
    status: row.status,
    reviewerUserId: row.reviewerUserId,
    createdAt: row.createdAt.toISOString(),
    decidedAt: row.decidedAt === null ? null : row.decidedAt.toISOString(),
  });

  /**
   * FR-074, FR-075. Admin_Role member submits a DRAFT case. One transaction: case row lock, then
   * organization row lock; requirements check against the configured list for the organization
   * type (OD-01, unset gives `POLICY_NOT_CONFIGURED`); case DRAFT to SUBMITTED; a REJECTED
   * organization returns to PENDING with one Status_History row; `VerificationSubmitted` is added
   * to the Outbox. A PENDING organization keeps its status, so it gets no Status_History row.
   */
  async function submitCase(input: SubmitCaseInput): Promise<CaseActionResult> {
    const { scope, caseId } = input;
    return deps.uow.run(async ({ repositories, outbox, tx }) => {
      const locked = await lockVerificationCaseForUpdate(
        tx,
        caseId,
        scope.organizationId,
      );
      if (locked === null) throw notFound();
      const lockedOrg = await lockOrganizationForUpdate(
        tx,
        scope.organizationId,
      );
      if (lockedOrg === null) throw notFound();
      if (lockedOrg.status === "SUSPENDED") throw organizationSuspended();

      const nextCase = nextCaseStatus(locked.status, "submit");
      if (isInvalidTransition(nextCase)) throw invalidStateTransition();
      if (lockedOrg.status !== "PENDING" && lockedOrg.status !== "REJECTED") {
        throw invalidStateTransition();
      }

      const required =
        deps.policy().verificationDocumentRequirements?.[
          lockedOrg.organizationType
        ];
      if (required === undefined) throw policyNotConfigured();
      const documents = await repositories.verifications.listDocuments(
        scope,
        caseId,
      );
      const present = new Set(documents.map((d) => d.documentType));
      const missing = required.filter((code) => !present.has(code));
      if (missing.length > 0) {
        throw verificationRequirementsNotMet(undefined, {
          missingRequirements: missing,
        });
      }

      const org = await repositories.organizations.findByIdForInternal(
        scope.organizationId,
      );
      if (org === null) throw notFound();
      let aggregateVersion = org.aggregateVersion;
      let organizationStatus: OrganizationStatus = org.status;
      if (org.status === "REJECTED") {
        const next = nextOrganizationStatus("REJECTED", "resubmit");
        if (isInvalidTransition(next)) throw invalidStateTransition();
        const applied =
          await repositories.organizations.updateStatusForInternal(
            scope.organizationId,
            org.aggregateVersion,
            { status: next, statusBeforeSuspension: null },
          );
        if (!applied) throw invalidStateTransition();
        aggregateVersion += 1;
        organizationStatus = next;
        await repositories.statusHistory.appendForInternal({
          organizationId: scope.organizationId,
          fromStatus: "REJECTED",
          toStatus: next,
          actorUserId: scope.callerUserId,
        });
      }

      const moved = await repositories.verifications.transitionCase(
        scope,
        caseId,
        "DRAFT",
        { status: nextCase },
      );
      if (!moved) throw invalidStateTransition();

      await outbox.add(
        buildVerificationSubmitted(eventContext(input.correlationId), {
          organizationId: scope.organizationId,
          verificationCaseId: caseId,
          aggregateVersion,
          attemptNumber: locked.attemptNumber,
        }),
      );
      return {
        caseId,
        organizationId: scope.organizationId,
        status: nextCase,
        organizationStatus,
        aggregateVersion,
      };
    });
  }

  /** FR-076. SUBMITTED and IN_REVIEW cases, oldest first, keyset cursor over `(createdAt, id)`. */
  async function listReviewQueue(
    input: ReviewQueueInput,
  ): Promise<ReviewQueuePage> {
    const policy = deps.policy();
    const maxLimit = policy.listMaxLimit ?? DEFAULT_AUDIT_LIST_MAX_LIMIT;
    const defaultLimit = Math.min(
      policy.listDefaultLimit ?? DEFAULT_AUDIT_LIST_DEFAULT_LIMIT,
      maxLimit,
    );
    const limit = input.limit ?? defaultLimit;
    if (!Number.isInteger(limit) || limit < 1 || limit > maxLimit) {
      throw badRequest("The request is not valid.", {
        issues: [{ field: "limit", code: "invalid_limit" }],
      });
    }
    const after =
      input.cursor === undefined ? undefined : decodeAuditCursor(input.cursor);
    const rows = await deps.uow.run(({ repositories }) =>
      repositories.verifications.listQueuePageForInternal(
        limit,
        after === undefined
          ? undefined
          : { createdAt: after.occurredAt, id: after.id },
      ),
    );
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: page.map(toView),
      nextCursor:
        rows.length > limit && last !== undefined
          ? encodeAuditCursor({ occurredAt: last.createdAt, id: last.id })
          : null,
    };
  }

  /** FR-087: an Admin_Role member reads the organization's cases with the decision reason. */
  async function listOrganizationCases(
    scope: TenantScope,
  ): Promise<{ readonly items: readonly VerificationCaseDetailView[] }> {
    const rows = await deps.uow.run(({ repositories }) =>
      repositories.verifications.listCases(scope),
    );
    return {
      items: rows.map((row) => ({
        ...toView(row),
        decisionReason: row.decisionReason,
      })),
    };
  }

  /**
   * One review action under the case and organization row locks. Checks, in order: the case exists,
   * conflict of interest (FR-082, re-read on every call), organization not suspended (FR-085), case
   * state (FR-081), then that the actor is the recorded Reviewer for a decision.
   */
  async function review(
    action: "startReview" | "approve" | "reject",
    input: ReviewActionInput,
    reason: string | null,
  ): Promise<CaseActionResult> {
    const { actorUserId, caseId } = input;
    return deps.uow.run(async ({ repositories, audit, outbox, tx }) => {
      const locked: LockedVerificationCase | null =
        await lockVerificationCaseForUpdate(tx, caseId);
      if (locked === null) throw notFound();
      const organizationId = locked.organizationId;
      const lockedOrg = await lockOrganizationForUpdate(tx, organizationId);
      if (lockedOrg === null) throw notFound();

      const membership = await repositories.memberships.findActiveForInternal(
        organizationId,
        actorUserId,
      );
      if (membership !== null) throw forbidden();
      if (lockedOrg.status === "SUSPENDED") throw organizationSuspended();

      const nextCase = nextCaseStatus(locked.status, action);
      if (isInvalidTransition(nextCase)) throw invalidStateTransition();
      if (action !== "startReview" && locked.reviewerUserId !== actorUserId) {
        throw forbidden();
      }

      const org =
        await repositories.organizations.findByIdForInternal(organizationId);
      if (org === null) throw notFound();
      const decidedAt = now();
      let aggregateVersion = org.aggregateVersion;
      let organizationStatus: OrganizationStatus = org.status;

      if (action === "startReview") {
        if (org.status !== "PENDING") throw invalidStateTransition();
        const moved =
          await repositories.verifications.transitionCaseForInternal(
            caseId,
            "SUBMITTED",
            { status: nextCase, reviewerUserId: actorUserId },
          );
        if (!moved) throw invalidStateTransition();
      } else {
        const nextOrg = nextOrganizationStatus(org.status, action);
        if (isInvalidTransition(nextOrg)) throw invalidStateTransition();
        const moved =
          await repositories.verifications.transitionCaseForInternal(
            caseId,
            "IN_REVIEW",
            {
              status: nextCase,
              decidedAt,
              ...(action === "reject" ? { decisionReason: reason } : {}),
            },
          );
        if (!moved) throw invalidStateTransition();
        const applied =
          await repositories.organizations.updateStatusForInternal(
            organizationId,
            org.aggregateVersion,
            { status: nextOrg, statusBeforeSuspension: null },
          );
        if (!applied) throw invalidStateTransition();
        aggregateVersion += 1;
        organizationStatus = nextOrg;
        await repositories.statusHistory.appendForInternal({
          organizationId,
          fromStatus: org.status,
          toStatus: nextOrg,
          reason: action === "reject" ? reason : null,
          actorUserId,
        });
        // The reason is stored only. Neither event builder accepts it (FR-087, EVT-005).
        await outbox.add(
          action === "approve"
            ? buildOrganizationVerified(eventContext(input.correlationId), {
                organizationId,
                aggregateVersion,
              })
            : buildOrganizationRejected(eventContext(input.correlationId), {
                organizationId,
                aggregateVersion,
                verificationCaseId: caseId,
              }),
        );
      }

      await audit.record({
        actor: actorUserId,
        action: "verification.decision",
        resource: `verification_case:${caseId}`,
        outcome: "SUCCESS",
        correlationId: input.correlationId,
        metadata: {
          organizationId,
          aggregateVersion,
          verificationCaseId: caseId,
          decision:
            action === "startReview"
              ? "START_REVIEW"
              : action === "approve"
                ? "APPROVED"
                : "REJECTED",
        },
      });
      return {
        caseId,
        organizationId,
        status: nextCase,
        organizationStatus,
        aggregateVersion,
      };
    });
  }

  const startReview = (input: ReviewActionInput) =>
    review("startReview", input, null);
  const approveCase = (input: ReviewActionInput) =>
    review("approve", input, null);
  /** FR-079, FR-080. The reason is validated before any database access. */
  const rejectCase = async (input: RejectCaseInput) =>
    review("reject", input, validateStatusReason(input.reason));

  return {
    openCase,
    uploadDocument,
    deleteDocument,
    maxUploadBytes,
    submitCase,
    listReviewQueue,
    listOrganizationCases,
    startReview,
    approveCase,
    rejectCase,
  };
}

export type VerificationWorkflow = ReturnType<
  typeof createVerificationWorkflow
>;
