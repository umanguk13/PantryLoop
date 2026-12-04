import { Injectable, inject } from "@angular/core";
import {
  API_CLIENT,
  normalizeNonEnvelopeFailure,
  type ApiResponse,
  type Submission,
} from "@pantryloop/frontend/core/api";
import { z } from "zod";

const uuid = z.uuid();
export const organizationType = z.enum(["DONOR", "NGO", "DELIVERY_PARTNER"]);
const status = z.enum(["PENDING", "VERIFIED", "REJECTED", "SUSPENDED"]);
export const verificationCaseStatus = z.enum([
  "DRAFT",
  "SUBMITTED",
  "IN_REVIEW",
  "APPROVED",
  "REJECTED",
]);
const organizationRole = z.enum([
  "DONOR_ADMIN",
  "DONOR_STAFF",
  "NGO_ADMIN",
  "NGO_STAFF",
  "DELIVERY_ADMIN",
  "DELIVERY_OPERATOR",
]);
const text = (max: number) =>
  z
    .string({ error: "organization.invalidField" })
    .trim()
    .min(1, "organization.invalidField")
    .max(max, "organization.invalidField");
const optionalText = (max: number) =>
  z.string().trim().max(max, "organization.invalidField").default("");
// i18n-used: organization.invalidField
export const profileFields = z.object({
  legalName: text(200),
  displayName: text(200),
  publicLabel: optionalText(100),
  description: optionalText(2000),
});
export const registrationSchema = profileFields.extend({
  organizationType: organizationType,
});
export const invitationCodeSchema = z.object({
  code: z
    .string({ error: "organization.invitationRequired" })
    .trim()
    .min(1, "organization.invitationRequired")
    .max(256, "organization.invalidField"),
});
// i18n-used: organization.invitationRequired
const summary = z.object({
  id: uuid,
  organizationType,
  status,
  role: organizationRole,
  displayName: z.string().nullable(),
});
const profile = z
  .object({
    id: uuid,
    organizationType,
    status,
    aggregateVersion: z.number().int().positive(),
    callerRole: organizationRole,
    legalName: z.string().optional(),
    displayName: z.string(),
    publicLabel: z.string().nullable(),
    description: z.string().nullable(),
  })
  .refine(
    (value) =>
      rolesFor(value.organizationType).includes(value.callerRole) &&
      (!value.callerRole.endsWith("_ADMIN") ||
        typeof value.legalName === "string"),
  )
  .transform((value) => ({
    ...value,
    legalName: value.callerRole.endsWith("_ADMIN")
      ? value.legalName
      : undefined,
  }));
const member = z.object({
  membershipId: uuid,
  userId: uuid,
  role: organizationRole,
  status: z.literal("ACTIVE"),
  joinedAt: z.iso.datetime({ offset: true }),
});
const invitation = z.object({
  invitationId: uuid,
  role: organizationRole,
  status: z.enum(["PENDING", "ACCEPTED", "REVOKED", "EXPIRED"]),
  expiresAt: z.iso.datetime({ offset: true }),
  createdAt: z.iso.datetime({ offset: true }),
  createdByUserId: uuid,
});
const registered = z.object({ id: uuid, status: z.literal("PENDING") });
const accepted = z.object({
  organizationId: uuid,
  membershipId: uuid,
  role: organizationRole,
});
const removed = z.object({
  membershipId: uuid,
  userId: uuid,
  status: z.literal("REMOVED"),
});
const verificationCase = z.object({
  id: uuid,
  organizationId: uuid,
  attemptNumber: z.number().int().positive(),
  status: verificationCaseStatus,
  reviewerUserId: uuid.nullable(),
  createdAt: z.iso.datetime({ offset: true }),
  decidedAt: z.iso.datetime({ offset: true }).nullable(),
});
const verificationCaseDetail = verificationCase.extend({
  decisionReason: z.string().nullable(),
});
const openedVerificationCase = z.object({
  id: uuid,
  attemptNumber: z.number().int().positive(),
  status: z.literal("DRAFT"),
  createdAt: z.iso.datetime({ offset: true }),
});
const verificationDocument = z.object({
  id: uuid,
  verificationCaseId: uuid,
  documentType: z.string(),
  contentType: z.string(),
  sizeBytes: z.number().int().nonnegative(),
  createdAt: z.iso.datetime({ offset: true }),
});
const documentAccess = z.object({
  url: z.url(),
  expiresInSeconds: z.number().int().positive(),
});
const caseAction = z.object({
  caseId: uuid,
  organizationId: uuid,
  status: verificationCaseStatus,
  organizationStatus: status,
  aggregateVersion: z.number().int().positive(),
});
const statusHistoryEntry = z.object({
  id: uuid,
  fromStatus: z.string(),
  toStatus: z.string(),
  occurredAt: z.iso.datetime({ offset: true }),
  reason: z.string().nullable().optional(),
  actorUserId: uuid.optional(),
});
const organizationStatusResult = z.object({
  organizationId: uuid,
  status,
  aggregateVersion: z.number().int().positive(),
});
export type OrganizationSummary = z.infer<typeof summary>;
export type OrganizationProfile = z.infer<typeof profile>;
export type OrganizationMember = z.infer<typeof member>;
export type OrganizationInvitation = z.infer<typeof invitation>;
export type VerificationCase = z.infer<typeof verificationCaseDetail>;
export type VerificationDocument = z.infer<typeof verificationDocument>;
export type ReviewQueueCase = z.infer<typeof verificationCase>;
export type OrganizationStatusHistoryEntry = z.infer<
  typeof statusHistoryEntry
>;
export type OrganizationRole = z.infer<typeof organizationRole>;
export type Registration = z.infer<typeof registrationSchema>;
export type ProfileFields = z.infer<typeof profileFields>;

export function rolesFor(
  type: z.infer<typeof organizationType>,
): readonly OrganizationRole[] {
  switch (type) {
    case "DONOR":
      return ["DONOR_ADMIN", "DONOR_STAFF"];
    case "NGO":
      return ["NGO_ADMIN", "NGO_STAFF"];
    case "DELIVERY_PARTNER":
      return ["DELIVERY_ADMIN", "DELIVERY_OPERATOR"];
  }
}

function decode<T>(response: ApiResponse<unknown>, schema: z.ZodType<T>): T {
  const parsed = schema.safeParse(response.body);
  if (!parsed.success)
    throw normalizeNonEnvelopeFailure({
      kind: "contract",
      status: response.status,
      correlationIdHeader: response.correlationId ?? null,
    });
  return parsed.data;
}

// @no-session-data: stateless adapter; requests and state belong to the session-scoped workspace
@Injectable()
export class OrganizationApi {
  private readonly client = inject(API_CLIENT);
  async list(signal: AbortSignal) {
    return decode(
      await this.client.get("/organizations", { signal }),
      z.object({ items: z.array(summary) }),
    ).items;
  }
  async read(id: string, signal: AbortSignal) {
    return decode(
      await this.client.get(`/organizations/${id}`, { signal }),
      profile,
    );
  }
  async register(
    body: Registration,
    submission: Submission,
    signal: AbortSignal,
  ) {
    return decode(
      await this.client.post("/organizations", body, submission, { signal }),
      registered,
    );
  }
  async update(
    id: string,
    body: ProfileFields & { expectedVersion: number },
    submission: Submission,
    signal: AbortSignal,
  ) {
    return decode(
      await this.client.patch(
        `/organizations/${id}/profile`,
        {
          ...body,
          publicLabel: body.publicLabel || null,
          description: body.description || null,
        },
        submission,
        { signal },
      ),
      profile,
    );
  }
  async members(id: string, signal: AbortSignal) {
    return decode(
      await this.client.get(`/organizations/${id}/members`, { signal }),
      z.object({ members: z.array(member) }),
    ).members;
  }
  async changeRole(
    id: string,
    membershipId: string,
    role: OrganizationRole,
    submission: Submission,
    signal: AbortSignal,
  ) {
    return decode(
      await this.client.patch(
        `/organizations/${id}/members/${membershipId}`,
        { role },
        submission,
        { signal },
      ),
      member,
    );
  }
  async invitations(id: string, signal: AbortSignal) {
    return decode(
      await this.client.get(`/organizations/${id}/invitations`, { signal }),
      z.object({ invitations: z.array(invitation) }),
    ).invitations;
  }
  async invite(
    id: string,
    role: OrganizationRole,
    submission: Submission,
    signal: AbortSignal,
  ) {
    return decode(
      await this.client.post(
        `/organizations/${id}/invitations`,
        { role },
        submission,
        { signal },
      ),
      invitation.extend({ code: z.string().min(1) }),
    );
  }
  async accept(code: string, submission: Submission, signal: AbortSignal) {
    return decode(
      await this.client.post(
        "/organizations/invitations/accept",
        { code },
        submission,
        { signal },
      ),
      accepted,
    );
  }
  async removeMember(
    id: string,
    membershipId: string,
    submission: Submission,
    signal: AbortSignal,
  ) {
    return decode(
      await this.client.delete(
        `/organizations/${id}/members/${membershipId}`,
        submission,
        { signal },
      ),
      removed,
    );
  }
  async leave(id: string, submission: Submission, signal: AbortSignal) {
    return decode(
      await this.client.post(
        `/organizations/${id}/members/me/leave`,
        {},
        submission,
        { signal },
      ),
      removed,
    );
  }
  async verificationCases(id: string, signal: AbortSignal) {
    return decode(
      await this.client.get(`/organizations/${id}/verification-cases`, {
        signal,
      }),
      z.object({ items: z.array(verificationCaseDetail) }),
    ).items;
  }
  async openVerificationCase(
    id: string,
    submission: Submission,
    signal: AbortSignal,
  ) {
    return decode(
      await this.client.post(
        `/organizations/${id}/verification-cases`,
        {},
        submission,
        { signal },
      ),
      openedVerificationCase,
    );
  }
  async uploadVerificationDocument(
    id: string,
    caseId: string,
    documentType: string,
    file: File,
    submission: Submission,
    signal: AbortSignal,
  ) {
    const body = new FormData();
    body.append("documentType", documentType);
    body.append("file", file);
    return decode(
      await this.client.post(
        `/organizations/${id}/verification-cases/${caseId}/documents`,
        body,
        submission,
        { signal },
      ),
      verificationDocument,
    );
  }
  async deleteVerificationDocument(
    id: string,
    caseId: string,
    documentId: string,
    submission: Submission,
    signal: AbortSignal,
  ) {
    await this.client.delete(
      `/organizations/${id}/verification-cases/${caseId}/documents/${documentId}`,
      submission,
      { signal },
    );
  }
  async verificationDocumentAccess(
    id: string,
    caseId: string,
    documentId: string,
    signal: AbortSignal,
  ) {
    return decode(
      await this.client.get(
        `/organizations/${id}/verification-cases/${caseId}/documents/${documentId}/access`,
        { signal },
      ),
      documentAccess,
    );
  }
  async submitVerificationCase(
    id: string,
    caseId: string,
    submission: Submission,
    signal: AbortSignal,
  ) {
    return decode(
      await this.client.post(
        `/organizations/${id}/verification-cases/${caseId}/submit`,
        {},
        submission,
        { signal },
      ),
      caseAction,
    );
  }
  async reviewQueue(cursor: string | null, signal: AbortSignal) {
    return decode(
      await this.client.get("/verification-cases", {
        query: cursor === null ? {} : { cursor },
        signal,
      }),
      z.object({
        items: z.array(verificationCase),
        nextCursor: z.string().nullable(),
      }),
    );
  }
  async reviewAction(
    caseId: string,
    action: "start-review" | "approve" | "reject",
    reason: string | null,
    submission: Submission,
    signal: AbortSignal,
  ) {
    return decode(
      await this.client.post(
        `/verification-cases/${caseId}/${action}`,
        reason === null ? {} : { reason },
        submission,
        { signal },
      ),
      caseAction,
    );
  }
  async manageStatus(
    id: string,
    action: "suspend" | "reactivate",
    reason: string,
    submission: Submission,
    signal: AbortSignal,
  ) {
    return decode(
      await this.client.post(
        `/organizations/${id}/${action}`,
        { reason },
        submission,
        { signal },
      ),
      organizationStatusResult,
    );
  }
  async statusHistory(id: string, signal: AbortSignal) {
    return decode(
      await this.client.get(`/organizations/${id}/status-history`, { signal }),
      z.object({ items: z.array(statusHistoryEntry) }),
    ).items;
  }
  async revoke(
    id: string,
    invitationId: string,
    submission: Submission,
    signal: AbortSignal,
  ) {
    return decode(
      await this.client.delete(
        `/organizations/${id}/invitations/${invitationId}`,
        submission,
        { signal },
      ),
      invitation,
    );
  }
}
