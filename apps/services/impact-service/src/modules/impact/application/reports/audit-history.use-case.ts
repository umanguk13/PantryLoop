// Task 13.2: Platform_Admin-only, cursor-paginated audit history (FR-061, SEC-005).
// Responses carry no private address or contact data; metadata is already
// allowlisted at write time and re-checked by the privacy suite.
import { badRequest } from "@pantryloop/backend-common";
import type { PrismaClient } from "../../infrastructure/prisma/generated/client.ts";

export interface AuditHistoryItem {
  readonly id: string;
  readonly occurredAt: string;
  readonly actor: string;
  readonly action: string;
  readonly resource: string;
  readonly outcome: string;
  readonly correlationId: string | null;
}

export interface AuditHistoryPage {
  readonly items: readonly AuditHistoryItem[];
  readonly nextCursor: string | null;
}

function decodeCursor(cursor: string): { occurredAt: Date; id: string } {
  try {
    const bytes = Buffer.from(cursor, "base64url");
    if (bytes.toString("base64url") !== cursor) throw new Error("invalid");
    const value = JSON.parse(bytes.toString("utf8")) as {
      occurredAt?: unknown;
      id?: unknown;
    };
    if (typeof value.occurredAt !== "string" || typeof value.id !== "string") {
      throw new Error("invalid");
    }
    const occurredAt = new Date(value.occurredAt);
    if (Number.isNaN(occurredAt.getTime())) throw new Error("invalid");
    return { occurredAt, id: value.id };
  } catch {
    throw badRequest("The pagination cursor is invalid.");
  }
}

export async function auditHistory(
  deps: { readonly client: PrismaClient },
  options: { readonly limit: number; readonly cursor?: string | undefined },
): Promise<AuditHistoryPage> {
  const cursor =
    options.cursor === undefined ? undefined : decodeCursor(options.cursor);
  const rows = await deps.client.auditEvent.findMany({
    where:
      cursor === undefined
        ? {}
        : {
            OR: [
              { occurredAt: { lt: cursor.occurredAt } },
              { occurredAt: cursor.occurredAt, id: { lt: cursor.id } },
            ],
          },
    orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
    take: options.limit + 1,
  });
  const items = rows.slice(0, options.limit).map((row) => ({
    id: row.id,
    occurredAt: row.occurredAt.toISOString(),
    actor: row.actor,
    action: row.action,
    resource: row.resource,
    outcome: row.outcome,
    correlationId: row.correlationId,
  }));
  const last = rows.length > options.limit ? items.at(-1) : undefined;
  return {
    items,
    nextCursor:
      last === undefined
        ? null
        : Buffer.from(
            JSON.stringify({ occurredAt: last.occurredAt, id: last.id }),
          ).toString("base64url"),
  };
}
