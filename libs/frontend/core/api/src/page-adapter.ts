/**
 * PageAdapter: the only file that knows the wire pagination convention (integration contract
 * section 18): request `limit` and opaque `cursor`, response `{ items, nextCursor }`.
 * A different server convention changes this file only (Requirement 21.1).
 * No Angular, HTTP or storage import.
 */
import type { Page } from "@pantryloop/frontend/shared/models";
import type { QueryValue } from "./request-builder.ts";

// TEMPORARY(contract: list endpoint pagination envelope (no list endpoint in apps/api-gateway/openapi.yaml; integration contract section 18), reconcile: task 46)
/** The response body shape the server sends for a list endpoint. */
export interface WirePage<T> {
  readonly items: readonly T[];
  readonly nextCursor?: string | null | undefined;
}

/** Wire query parameter names. */
export const PAGE_LIMIT_PARAM = "limit";
export const PAGE_CURSOR_PARAM = "cursor";

/** The "more data" signal is a non-empty `nextCursor`. */
const hasMoreSignal = (
  nextCursor: string | null | undefined,
): nextCursor is string =>
  typeof nextCursor === "string" && nextCursor.length > 0;

/** Converts a wire page into a `Page<T>`. Items keep their order and count. */
export const toPage = <T>(wire: WirePage<T>): Page<T> => {
  const items = [...wire.items];
  return hasMoreSignal(wire.nextCursor)
    ? { items, nextCursor: wire.nextCursor, hasNext: true }
    : { items, hasNext: false };
};

/**
 * Query parameters for a page request. The cursor is opaque and is passed back unchanged.
 * Only `limit` and `cursor` are produced, so nothing private reaches the URL.
 */
export const pageQuery = (params: {
  readonly limit?: number;
  readonly cursor?: string;
}): Readonly<Record<string, QueryValue>> => {
  const query: Record<string, QueryValue> = {};
  if (params.limit !== undefined) {
    if (!Number.isInteger(params.limit) || params.limit <= 0) {
      throw new RangeError("Page limit must be a positive integer.");
    }
    query[PAGE_LIMIT_PARAM] = params.limit;
  }
  if (params.cursor !== undefined && params.cursor.length > 0)
    query[PAGE_CURSOR_PARAM] = params.cursor;
  return query;
};

/** Query parameters for the page after `page`, or `undefined` when there is none. */
export const nextPageQuery = (
  page: Page<unknown>,
  limit?: number,
): Readonly<Record<string, QueryValue>> | undefined =>
  page.hasNext && page.nextCursor !== undefined
    ? pageQuery(
        limit === undefined
          ? { cursor: page.nextCursor }
          : { limit, cursor: page.nextCursor },
      )
    : undefined;
