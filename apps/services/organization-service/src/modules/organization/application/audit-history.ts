/**
 * Audit history reads (FR-111, FR-112, SEC-008, OD-16).
 *
 * `listAuditHistory` returns the Audit_Events of one Organization with cursor pagination, newest
 * first (order `occurred_at DESC, id DESC`, which is total and stable). An event belongs to an
 * Organization when its `resource` is `organization:<id>` or its allowlisted `metadata.organizationId`
 * is that id.
 *
 * - `view: "organization"` (Admin_Role member): only the organization-visible action set below.
 * - `view: "all"` (Platform_Admin): every Audit_Event of that Organization, including `DENIED` rows.
 *
 * The audit rows already carry no private address or contact data (the writer builds `metadata`
 * from an allowlist), and the result is projected to a fixed set of fields.
 *
 * The organization-visible action set follows the proposal of OD-16 (limited set, assumption until the
 * Product Owner decides): organization lifecycle and membership actions an administrator needs to
 * see. Hidden from organizations: `access.denied`, `account.status_change`, `private_contact.*`
 * and `document.access`, which describe platform-side or sensitive-data handling.
 *
 * The cursor is an opaque base64url string over `(occurredAt, id)`; a malformed cursor is a 400.
 */
import { badRequest } from "@pantryloop/backend-common";
import type { PrismaClient } from "../infrastructure/prisma/client.ts";

export const ORGANIZATION_VISIBLE_AUDIT_ACTIONS: readonly string[] =
  Object.freeze([
    "organization.register",
    "profile.change",
    "location.change",
    "storefront.grant",
    "storefront.revoke",
    "service_area.change",
    "capability.change",
    "invitation.create",
    "invitation.accept",
    "invitation.revoke",
    "membership.role_change",
    "membership.remove",
    "document.upload",
    "verification.decision",
    "organization.suspend",
    "organization.reactivate",
  ]);

export type AuditHistoryView = "organization" | "all";

export const DEFAULT_AUDIT_LIST_DEFAULT_LIMIT = 20;
export const DEFAULT_AUDIT_LIST_MAX_LIMIT = 100;

export interface AuditEventView {
  readonly id: string;
  readonly occurredAt: string;
  readonly actor: string;
  readonly action: string;
  readonly resource: string;
  readonly outcome: string;
  readonly correlationId: string | null;
  readonly metadata: Readonly<Record<string, unknown>>;
}

export interface AuditHistoryPage {
  readonly items: readonly AuditEventView[];
  readonly nextCursor: string | null;
}

export interface ListAuditHistoryInput {
  readonly organizationId: string;
  readonly view: AuditHistoryView;
  readonly limit?: number | undefined;
  readonly cursor?: string | undefined;
}

/** Read surface of the `audit_event` table (the runtime role has SELECT). */
export type AuditReadDb = Pick<PrismaClient, "auditEvent">;

export interface AuditHistoryDeps {
  readonly db: AuditReadDb;
  readonly defaultLimit?: number;
  readonly maxLimit?: number;
}

interface CursorPosition {
  readonly occurredAt: Date;
  readonly id: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function invalid(field: "cursor" | "limit"): never {
  throw badRequest("The request is not valid.", {
    issues: [{ field, code: `invalid_${field}` }],
  });
}

export function encodeAuditCursor(position: CursorPosition): string {
  return Buffer.from(
    JSON.stringify([position.occurredAt.toISOString(), position.id]),
    "utf8",
  ).toString("base64url");
}

export function decodeAuditCursor(cursor: string): CursorPosition {
  if (cursor.length === 0 || cursor.length > 200) return invalid("cursor");
  try {
    const parsed: unknown = JSON.parse(
      Buffer.from(cursor, "base64url").toString("utf8"),
    );
    if (
      Array.isArray(parsed) &&
      parsed.length === 2 &&
      typeof parsed[0] === "string" &&
      typeof parsed[1] === "string" &&
      UUID.test(parsed[1])
    ) {
      const occurredAt = new Date(parsed[0]);
      if (!Number.isNaN(occurredAt.getTime())) {
        return { occurredAt, id: parsed[1].toLowerCase() };
      }
    }
  } catch {
    // fall through to the single error below
  }
  return invalid("cursor");
}

function toView(row: {
  id: string;
  occurredAt: Date;
  actor: string;
  action: string;
  resource: string;
  outcome: string;
  correlationId: string | null;
  metadata: unknown;
}): AuditEventView {
  const metadata =
    typeof row.metadata === "object" &&
    row.metadata !== null &&
    !Array.isArray(row.metadata)
      ? (row.metadata as Record<string, unknown>)
      : {};
  return {
    id: row.id,
    occurredAt: row.occurredAt.toISOString(),
    actor: row.actor,
    action: row.action,
    resource: row.resource,
    outcome: row.outcome,
    correlationId: row.correlationId,
    metadata,
  };
}

export function createAuditHistory(deps: AuditHistoryDeps) {
  const maxLimit = deps.maxLimit ?? DEFAULT_AUDIT_LIST_MAX_LIMIT;
  const defaultLimit = Math.min(
    deps.defaultLimit ?? DEFAULT_AUDIT_LIST_DEFAULT_LIMIT,
    maxLimit,
  );

  async function listAuditHistory(
    input: ListAuditHistoryInput,
  ): Promise<AuditHistoryPage> {
    const limit = input.limit ?? defaultLimit;
    if (!Number.isInteger(limit) || limit < 1 || limit > maxLimit) {
      return invalid("limit");
    }
    const after =
      input.cursor === undefined ? undefined : decodeAuditCursor(input.cursor);

    const and: Array<Record<string, unknown>> = [
      {
        OR: [
          { resource: `organization:${input.organizationId}` },
          {
            metadata: {
              path: ["organizationId"],
              equals: input.organizationId,
            },
          },
        ],
      },
    ];
    if (input.view === "organization") {
      and.push({ action: { in: [...ORGANIZATION_VISIBLE_AUDIT_ACTIONS] } });
    }
    if (after !== undefined) {
      and.push({
        OR: [
          { occurredAt: { lt: after.occurredAt } },
          { occurredAt: after.occurredAt, id: { lt: after.id } },
        ],
      });
    }

    const rows = await deps.db.auditEvent.findMany({
      where: { AND: and },
      orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
      take: limit + 1,
    });
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    const nextCursor =
      rows.length > limit && last !== undefined
        ? encodeAuditCursor({ occurredAt: last.occurredAt, id: last.id })
        : null;
    return { items: page.map(toView), nextCursor };
  }

  return { listAuditHistory };
}

export type AuditHistory = ReturnType<typeof createAuditHistory>;
