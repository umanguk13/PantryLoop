/**
 * Repeated no-show pattern read for Platform_Admin manual review (FR-065).
 *
 * Read only. It never excludes an organization from matching or reservation, and it writes nothing. The
 * view holds counts and a timestamp, never a reason or appeal statement. `minCount` defaults to 2, which is
 * what "repeated" means; it is not a policy threshold. The caller must already be a verified Platform_Admin
 * (the router checks the role and passes the explicit bypass).
 */
import { z } from "zod";
import type { PlatformAdminBypass } from "../infrastructure/prisma/access.ts";
import {
  decodeCursor,
  encodeCursor,
  resolveLimit,
  type Page,
  type PageLimits,
} from "./pagination.ts";

export const DEFAULT_REPEATED_NO_SHOW_MIN_COUNT = 2;

const cursorSchema = z.strictObject({ o: z.uuid() });

export interface NoShowPatternView {
  readonly organizationId: string;
  readonly noShowCount: number;
  readonly lastNoShowAt: string;
}

export interface ListNoShowPatternsInput {
  readonly access: PlatformAdminBypass;
  readonly minCount?: number;
  readonly limit?: number;
  readonly cursor?: string;
}

export interface ListNoShowPatternsDependencies {
  readonly reader: {
    listRepeatedByOrganization(
      access: PlatformAdminBypass,
      query: {
        readonly minCount: number;
        readonly afterOrganizationId?: string;
        readonly take: number;
      },
    ): Promise<
      {
        readonly organizationId: string;
        readonly noShowCount: number;
        readonly lastNoShowAt: Date;
      }[]
    >;
  };
  readonly limits: PageLimits;
}

export type ListNoShowPatternsUseCase = (
  input: ListNoShowPatternsInput,
) => Promise<Page<NoShowPatternView>>;

export function createListNoShowPatterns(
  deps: ListNoShowPatternsDependencies,
): ListNoShowPatternsUseCase {
  return async (input) => {
    const limit = resolveLimit(input.limit, deps.limits);
    const decoded = decodeCursor(input.cursor, cursorSchema);
    const rows = await deps.reader.listRepeatedByOrganization(input.access, {
      minCount: input.minCount ?? DEFAULT_REPEATED_NO_SHOW_MIN_COUNT,
      ...(decoded === undefined ? {} : { afterOrganizationId: decoded.o }),
      take: limit + 1,
    });
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: page.map((row) => ({
        organizationId: row.organizationId,
        noShowCount: row.noShowCount,
        lastNoShowAt: row.lastNoShowAt.toISOString(),
      })),
      nextCursor:
        rows.length > limit && last !== undefined
          ? encodeCursor({ o: last.organizationId })
          : null,
    };
  };
}
