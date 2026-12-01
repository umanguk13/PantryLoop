import { badRequest, notFound } from "@pantryloop/backend-common";
import type { AppError } from "@pantryloop/backend-common";
import { findPrivateData } from "@pantryloop/contracts";
import type { DonationPolicyConfig } from "../infrastructure/policy/policy-config.ts";
import { DonationAuditRepository } from "../infrastructure/prisma/donation-audit.repository.ts";
import type { DonationUnitOfWork } from "../infrastructure/prisma/repositories.ts";
import { policyNotConfigured } from "../presentation/errors.ts";
import { decodeCursor, encodeCursor, resolveLimit } from "./pagination.ts";
import { readerUserId, type DonationReader } from "./read-donation.ts";

/**
 * Audit history read (FR-122, FR-123). Only a `DONOR_ADMIN` of the owning organization and a Platform_Admin
 * read a Donation's Audit_Events. `DONOR_STAFF`, other roles, other tenants and unknown ids all get the same
 * NOT_FOUND, and a donor-side refusal writes a DENIED audit event. Pages are ordered by (occurredAt, id) with
 * an opaque cursor. Rows carry codes, identifiers and times only: `metadata` is allowlisted when written and
 * is filtered again here, so no address, contact or signed URL can leave through this route.
 */

export interface AuditHistoryItem {
  readonly id: string;
  readonly occurredAt: string;
  readonly actor: string;
  readonly action: string;
  readonly outcome: string;
  readonly correlationId: string | null;
  readonly metadata: Readonly<Record<string, unknown>>;
}

export interface AuditHistoryPage {
  readonly items: readonly AuditHistoryItem[];
  readonly nextCursor: string | null;
}

export interface GetAuditHistoryCommand {
  readonly reader: DonationReader;
  readonly donationId: string;
  readonly limit?: number;
  readonly cursor?: string;
  readonly correlationId?: string;
}

export interface GetAuditHistoryDeps {
  readonly uow: DonationUnitOfWork;
  readonly policy: DonationPolicyConfig;
}

// Also drops pickup instructions (AC-011), which the shared private-data guard does not name.
const SIGNED_URL_KEY = /(url|uri|token|signature|link|instruction)/i;
const URL_VALUE = /[a-z][a-z0-9+.-]*:\/\//i;

function containsUrl(value: unknown): boolean {
  if (typeof value === "string") return URL_VALUE.test(value);
  return Array.isArray(value) && value.some(containsUrl);
}

/** Keeps only metadata entries that carry no private data (defense in depth over the write allowlist). */
function safeMetadata(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }
  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (
      findPrivateData({ [key]: entry }).length === 0 &&
      !SIGNED_URL_KEY.test(key) &&
      !containsUrl(entry)
    ) {
      result[key] = entry;
    }
  }
  return result;
}

type Outcome =
  | { readonly kind: "done"; readonly page: AuditHistoryPage }
  | { readonly kind: "rejected"; readonly error: AppError };

export async function getAuditHistory(
  deps: GetAuditHistoryDeps,
  command: GetAuditHistoryCommand,
): Promise<AuditHistoryPage> {
  const { reader, donationId } = command;
  const limit = resolveLimit(command.limit, {
    defaultLimit: deps.policy.listDefaultLimit,
    maxLimit: deps.policy.listMaxLimit,
  });
  if (limit === undefined) throw policyNotConfigured();
  if (!Number.isInteger(limit) || limit < 1) {
    throw badRequest("The limit is invalid.");
  }
  let after: { occurredAt: Date; id: string } | undefined;
  if (command.cursor !== undefined) {
    const [occurredAt, id] = decodeCursor(command.cursor, 2) as [
      string,
      string,
    ];
    const at = new Date(occurredAt);
    if (
      Number.isNaN(at.getTime()) ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        id,
      )
    ) {
      throw badRequest("The cursor is invalid.");
    }
    after = { occurredAt: at, id };
  }
  const correlation =
    command.correlationId === undefined
      ? {}
      : { correlationId: command.correlationId };

  const outcome = await deps.uow.run(
    async ({ tx, repositories, audit }): Promise<Outcome> => {
      const deny = async (reasonCode: string): Promise<Outcome> => {
        await audit.record({
          actor: readerUserId(reader),
          action: "ACCESS_DENIED",
          resource: `donation:${donationId}`,
          outcome: "DENIED",
          ...correlation,
          metadata: {
            resourceType: "donation_audit",
            reasonCode,
            requiredRoleCode: "DONOR_ADMIN",
          },
        });
        return { kind: "rejected", error: notFound() };
      };

      const auditEvents = new DonationAuditRepository(tx);
      let rows;
      if (reader.kind === "PLATFORM_ADMIN") {
        if (
          (await repositories.donations.findByIdForInternal(donationId)) ===
          null
        ) {
          return { kind: "rejected", error: notFound() };
        }
        rows = await auditEvents.listForDonationForInternal(
          donationId,
          limit + 1,
          after,
        );
      } else {
        if (reader.role !== "DONOR_ADMIN") return deny("NOT_DONOR_ADMIN");
        if (
          (await repositories.donations.findById(reader.scope, donationId)) ===
          null
        ) {
          return deny("NOT_FOUND");
        }
        rows = await auditEvents.listForDonation(
          reader.scope,
          donationId,
          limit + 1,
          after,
        );
      }
      const pageRows = rows.slice(0, limit);
      const last = pageRows[pageRows.length - 1];
      return {
        kind: "done",
        page: {
          items: pageRows.map((row): AuditHistoryItem => ({
            id: row.id,
            occurredAt: row.occurredAt.toISOString(),
            actor: row.actor,
            action: row.action,
            outcome: row.outcome,
            correlationId: row.correlationId,
            metadata: safeMetadata(row.metadata),
          })),
          nextCursor:
            rows.length > limit && last !== undefined
              ? encodeCursor([last.occurredAt.toISOString(), last.id])
              : null,
        },
      };
    },
  );

  if (outcome.kind === "rejected") throw outcome.error;
  return outcome.page;
}
