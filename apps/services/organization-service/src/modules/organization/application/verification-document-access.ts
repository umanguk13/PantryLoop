/**
 * Verification document access (FR-088, FR-089, SEC-012, NFR-004).
 *
 * An Admin_Role member of the owning organization, or a Platform_Admin, gets a signed URL for one
 * stored document. Order, so a failed request leaves nothing behind:
 *   1. the signed-URL expiry (OD-12, `STORAGE_SIGNED_URL_TTL_SECONDS`) must be configured. Unset or
 *      unusable gives `POLICY_NOT_CONFIGURED`. There is no default
 *   2. the document is looked up (tenant scoped for members). Unknown, deleted or foreign ids read as
 *      not found
 *   3. the URL is created. A missing object reads as not found, any other adapter failure as
 *      `STORAGE_UNAVAILABLE`
 *   4. one `document.access` Audit_Event is committed. If that fails the URL is dropped and never
 *      returned
 *
 * The signed URL is a bearer credential. It is returned to the caller and nowhere else: not logged,
 * not in the audit row, not in an event, not in an error. Audit metadata carries identifiers only.
 * The route sets `Cache-Control: no-store` on the response.
 */
import { notFound } from "@pantryloop/backend-common";
import type { TenantScope } from "../domain/tenant-scope.ts";
import type { OrganizationPolicyConfig } from "../infrastructure/policy/policy-config.ts";
import type { OrganizationRepositories } from "../infrastructure/prisma/repositories.ts";
import type { OrganizationUnitOfWork } from "../infrastructure/prisma/unit-of-work.ts";
import {
  StorageObjectNotFoundError,
  VERIFICATION_DOCUMENTS_BUCKET,
  type DocumentStoragePort,
} from "../infrastructure/storage/document-storage.ts";
import {
  policyNotConfigured,
  storageUnavailable,
} from "../presentation/errors.ts";

export interface VerificationDocumentAccessDeps {
  readonly uow: OrganizationUnitOfWork<OrganizationRepositories>;
  readonly storage: DocumentStoragePort;
  /** Read at call time. An unset expiry fails closed. */
  readonly policy: () => OrganizationPolicyConfig;
}

export interface MemberDocumentAccessInput {
  readonly scope: TenantScope;
  readonly caseId: string;
  readonly documentId: string;
  readonly correlationId: string;
}

export interface PlatformDocumentAccessInput {
  readonly actorUserId: string;
  readonly caseId: string;
  readonly documentId: string;
  readonly correlationId: string;
}

export interface DocumentAccessGrant {
  /** Bearer credential. Never log or store. */
  readonly url: string;
  readonly expiresInSeconds: number;
}

interface FoundDocument {
  readonly id: string;
  readonly storageKey: string;
  readonly organizationId: string;
}

export function createVerificationDocumentAccess(
  deps: VerificationDocumentAccessDeps,
) {
  /** FR-089. */
  function signedUrlTtl(): number {
    const ttl = deps.policy().storageSignedUrlTtlSeconds;
    if (ttl === undefined || !Number.isSafeInteger(ttl) || ttl <= 0) {
      throw policyNotConfigured();
    }
    return ttl;
  }

  async function sign(key: string, ttl: number): Promise<string> {
    try {
      return await deps.storage.createSignedUrl(
        VERIFICATION_DOCUMENTS_BUCKET,
        key,
        ttl,
      );
    } catch (error) {
      if (error instanceof StorageObjectNotFoundError) throw notFound();
      throw storageUnavailable();
    }
  }

  async function grant(
    actor: string,
    caseId: string,
    found: FoundDocument,
    correlationId: string,
    ttl: number,
  ): Promise<DocumentAccessGrant> {
    const url = await sign(found.storageKey, ttl);
    await deps.uow.run(({ audit }) =>
      audit.record({
        actor,
        action: "document.access",
        resource: `verification_document:${found.id}`,
        outcome: "SUCCESS",
        correlationId,
        metadata: {
          organizationId: found.organizationId,
          documentId: found.id,
          verificationCaseId: caseId,
        },
      }),
    );
    return { url, expiresInSeconds: ttl };
  }

  /** Admin_Role member of the owning organization (the route has already checked the role). */
  async function accessAsMember(
    input: MemberDocumentAccessInput,
  ): Promise<DocumentAccessGrant> {
    const { scope, caseId, documentId } = input;
    const ttl = signedUrlTtl();
    const found = await deps.uow.run(
      async ({ repositories }): Promise<FoundDocument> => {
        const row = await repositories.verifications.findDocument(
          scope,
          caseId,
          documentId,
        );
        if (row === null) throw notFound();
        return {
          id: row.id,
          storageKey: row.storageKey,
          organizationId: scope.organizationId,
        };
      },
    );
    return grant(scope.callerUserId, caseId, found, input.correlationId, ttl);
  }

  /** Platform_Admin (the route has already checked the platform role). */
  async function accessAsPlatformAdmin(
    input: PlatformDocumentAccessInput,
  ): Promise<DocumentAccessGrant> {
    const { caseId, documentId } = input;
    const ttl = signedUrlTtl();
    const found = await deps.uow.run(
      async ({ repositories }): Promise<FoundDocument> => {
        const verificationCase =
          await repositories.verifications.findCaseByIdForInternal(caseId);
        if (verificationCase === null) throw notFound();
        const documents =
          await repositories.verifications.listDocumentsForInternal(caseId);
        const row = documents.find((document) => document.id === documentId);
        if (row === undefined) throw notFound();
        return {
          id: row.id,
          storageKey: row.storageKey,
          organizationId: verificationCase.organizationId,
        };
      },
    );
    return grant(input.actorUserId, caseId, found, input.correlationId, ttl);
  }

  return { accessAsMember, accessAsPlatformAdmin };
}

export type VerificationDocumentAccess = ReturnType<
  typeof createVerificationDocumentAccess
>;
