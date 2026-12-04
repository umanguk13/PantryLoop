// Task 11.2: cursor-paginated completed-donations and Platform_Admin-only
// exceptions (unreconciled completions) reports (FR-007, FR-052, API-006).
import { badRequest } from "@pantryloop/backend-common";
import type { ReportFilter } from "../../domain/report-filter.ts";
import type { RoleScope } from "../../domain/role-scope.ts";
import type { DonationFunnelState } from "../../domain/funnel-state.ts";
import type { PrismaClient } from "../../infrastructure/prisma/generated/client.ts";
import { DonationImpactStateRepository } from "../../infrastructure/prisma/donation-impact-state.repository.ts";

export interface CompletedDonationItem {
  readonly donationId: string;
  readonly donorOrganizationId: string;
  readonly ngoOrganizationId: string | null;
  readonly fulfillmentMode: "NGO_SELF_PICKUP" | "DELIVERY_PARTNER" | null;
  readonly verifiedCompletedQuantity: {
    readonly amount: string;
    readonly unitCode: string;
  } | null;
  readonly completedAt: string | null;
}

export interface ExceptionItem {
  readonly donationId: string;
  readonly donorOrganizationId: string;
  readonly ngoOrganizationId: string | null;
  readonly completedAt: string | null;
}

export interface Page<T> {
  readonly items: readonly T[];
  readonly nextCursor: string | null;
}

export function decodeCursor(cursor: string): { donationId: string } {
  try {
    const bytes = Buffer.from(cursor, "base64url");
    if (bytes.toString("base64url") !== cursor) throw new Error("invalid");
    const value = JSON.parse(bytes.toString("utf8")) as {
      donationId?: unknown;
    };
    if (typeof value.donationId !== "string" || value.donationId === "") {
      throw new Error("invalid");
    }
    return { donationId: value.donationId };
  } catch {
    throw badRequest("The pagination cursor is invalid.");
  }
}

const encodeCursor = (donationId: string): string =>
  Buffer.from(JSON.stringify({ donationId })).toString("base64url");

function page<T extends { donationId: string }>(
  rows: readonly T[],
  limit: number,
): Page<T> {
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return {
    items,
    nextCursor:
      rows.length > limit && last !== undefined
        ? encodeCursor(last.donationId)
        : null,
  };
}

const toCompleted = (state: DonationFunnelState): CompletedDonationItem => ({
  donationId: state.donationId,
  donorOrganizationId: state.donorOrganizationId,
  ngoOrganizationId: state.ngoOrganizationId ?? null,
  fulfillmentMode: state.fulfillmentMode ?? null,
  verifiedCompletedQuantity: state.verifiedCompletedQuantity ?? null,
  completedAt: state.completedAtUtc ?? null,
});

const toException = (state: DonationFunnelState): ExceptionItem => ({
  donationId: state.donationId,
  donorOrganizationId: state.donorOrganizationId,
  ngoOrganizationId: state.ngoOrganizationId ?? null,
  completedAt: state.completedAtUtc ?? null,
});

export interface ListDeps {
  readonly client: PrismaClient;
}

export async function completedDonations(
  deps: ListDeps,
  scope: RoleScope,
  filter: ReportFilter,
  options: { readonly limit: number; readonly cursor?: string | undefined },
): Promise<Page<CompletedDonationItem>> {
  const rows = await deps.client.$transaction((tx) =>
    new DonationImpactStateRepository(tx).pageByOutcome(
      scope,
      filter,
      "COMPLETED",
      {
        limit: options.limit + 1,
        cursor:
          options.cursor === undefined
            ? undefined
            : decodeCursor(options.cursor),
      },
    ),
  );
  return page(rows.map(toCompleted), options.limit);
}

/** Platform_Admin only; the router enforces the role gate (FR-052). */
export async function unreconciledExceptions(
  deps: ListDeps,
  scope: RoleScope,
  filter: ReportFilter,
  options: { readonly limit: number; readonly cursor?: string | undefined },
): Promise<Page<ExceptionItem>> {
  const rows = await deps.client.$transaction((tx) =>
    new DonationImpactStateRepository(tx).pageByOutcome(
      scope,
      filter,
      "UNRECONCILED",
      {
        limit: options.limit + 1,
        cursor:
          options.cursor === undefined
            ? undefined
            : decodeCursor(options.cursor),
      },
    ),
  );
  return page(rows.map(toException), options.limit);
}
