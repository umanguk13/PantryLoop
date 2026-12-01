/**
 * Reviewer read of Private_Contacts (FR-097, FR-016, PRV-001, AC-033).
 *
 * Allowed only for the Platform_Admin recorded as Reviewer of the case, only while the case is
 * IN_REVIEW, only with purpose `VERIFICATION_REVIEW`, and only without a Membership in the owning
 * organization (FR-082). Every refusal is 403 `FORBIDDEN`; an unknown case is 404. The case row is
 * locked for the read so a decision cannot land between the status check and the read.
 *
 * One `private_contact.admin_read` Audit_Event is committed in the same transaction. It carries the
 * organization id, case id and purpose code and no contact data. If the audit write fails nothing is
 * returned. The route sets `Cache-Control: no-store`.
 */
import { forbidden, notFound } from "@pantryloop/backend-common";
import type { ContactRecord } from "../infrastructure/prisma/contact.repository.ts";
import type { OrganizationRepositories } from "../infrastructure/prisma/repositories.ts";
import type { OrganizationUnitOfWork } from "../infrastructure/prisma/unit-of-work.ts";
import { lockVerificationCaseForUpdate } from "../infrastructure/prisma/verification-case-lock.ts";

export const VERIFICATION_REVIEW_PURPOSE = "VERIFICATION_REVIEW";

export interface VerificationReviewContactsDeps {
  readonly uow: OrganizationUnitOfWork<OrganizationRepositories>;
}

export interface ReviewContactsInput {
  readonly actorUserId: string;
  readonly caseId: string;
  /** Raw purpose from the request. Anything but `VERIFICATION_REVIEW` is refused. */
  readonly purpose: unknown;
  readonly correlationId: string;
}

export function createVerificationReviewContacts(
  deps: VerificationReviewContactsDeps,
) {
  async function readContacts(
    input: ReviewContactsInput,
  ): Promise<readonly ContactRecord[]> {
    if (input.purpose !== VERIFICATION_REVIEW_PURPOSE) throw forbidden();
    const { actorUserId, caseId } = input;
    return deps.uow.run(async ({ repositories, audit, tx }) => {
      const locked = await lockVerificationCaseForUpdate(tx, caseId);
      if (locked === null) throw notFound();
      const membership = await repositories.memberships.findActiveForInternal(
        locked.organizationId,
        actorUserId,
      );
      if (membership !== null) throw forbidden();
      if (locked.status !== "IN_REVIEW") throw forbidden();
      if (locked.reviewerUserId !== actorUserId) throw forbidden();

      const contacts = await repositories.contacts.listForInternal(
        locked.organizationId,
      );
      await audit.record({
        actor: actorUserId,
        action: "private_contact.admin_read",
        resource: `verification_case:${caseId}`,
        outcome: "SUCCESS",
        correlationId: input.correlationId,
        metadata: {
          organizationId: locked.organizationId,
          verificationCaseId: caseId,
          purposeCode: VERIFICATION_REVIEW_PURPOSE,
        },
      });
      return contacts;
    });
  }

  return { readContacts };
}

export type VerificationReviewContacts = ReturnType<
  typeof createVerificationReviewContacts
>;
