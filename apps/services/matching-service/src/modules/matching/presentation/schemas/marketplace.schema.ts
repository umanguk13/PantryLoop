import { z } from "zod";
import type { MarketplaceQuery } from "../../application/query-marketplace.ts";
import {
  codeListParam,
  cursorParam,
  instantParam,
  limitParam,
  numberParam,
  parseInput,
} from "./parse.ts";

/**
 * Query of `GET /api/v1/marketplace` (FR-010 to FR-016). Unknown keys are rejected. Every supplied filter is
 * ANDed. A caller organization is never read from the query: it comes from the verified-NGO gate.
 */
const marketplaceQuerySchema = z
  .strictObject({
    categoryCodes: codeListParam.optional(),
    centerLat: numberParam.pipe(z.number().min(-90).max(90)).optional(),
    centerLng: numberParam.pipe(z.number().min(-180).max(180)).optional(),
    radiusMeters: numberParam.pipe(z.number().positive()).optional(),
    withinMyServiceAreas: z.enum(["true", "false"]).optional(),
    pickupFrom: instantParam.optional(),
    pickupTo: instantParam.optional(),
    minQuantity: numberParam.pipe(z.number().nonnegative()).optional(),
    maxQuantity: numberParam.pipe(z.number().nonnegative()).optional(),
    requiredHandlingStorageTags: codeListParam.optional(),
    limit: limitParam.optional(),
    cursor: cursorParam.optional(),
  })
  .superRefine((query, ctx) => {
    const centerParts = [query.centerLat, query.centerLng, query.radiusMeters];
    const centerSupplied = centerParts.filter((part) => part !== undefined);
    if (centerSupplied.length > 0 && centerSupplied.length < 3) {
      ctx.addIssue({
        code: "custom",
        path: ["radiusMeters"],
        message: "center and radius are supplied together",
      });
    }
    if (centerSupplied.length === 3 && query.withinMyServiceAreas === "true") {
      ctx.addIssue({
        code: "custom",
        path: ["withinMyServiceAreas"],
        message: "one geographic filter at a time",
      });
    }
    if ((query.pickupFrom === undefined) !== (query.pickupTo === undefined)) {
      ctx.addIssue({
        code: "custom",
        path: ["pickupTo"],
        message: "window bounds are supplied together",
      });
    } else if (
      // When a field failed its own check, Zod hands this refinement the raw input, so check the type.
      query.pickupFrom instanceof Date &&
      query.pickupTo instanceof Date &&
      query.pickupFrom.getTime() > query.pickupTo.getTime()
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["pickupFrom"],
        message: "window start is after its end",
      });
    }
    if (
      typeof query.minQuantity === "number" &&
      typeof query.maxQuantity === "number" &&
      query.minQuantity > query.maxQuantity
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["minQuantity"],
        message: "minimum is above maximum",
      });
    }
  });

export type ParsedMarketplaceQuery = Omit<
  MarketplaceQuery,
  "callerOrganizationId"
>;

/** Throws VALIDATION_FAILED (400) with paths only. */
export function parseMarketplaceQuery(query: unknown): ParsedMarketplaceQuery {
  const parsed = parseInput(marketplaceQuerySchema, query);
  const geo: MarketplaceQuery["geo"] =
    parsed.centerLat !== undefined &&
    parsed.centerLng !== undefined &&
    parsed.radiusMeters !== undefined
      ? {
          kind: "CENTER",
          lat: parsed.centerLat,
          lng: parsed.centerLng,
          radiusMeters: parsed.radiusMeters,
        }
      : parsed.withinMyServiceAreas === "true"
        ? { kind: "OWN_SERVICE_AREAS" }
        : undefined;
  const quantity =
    parsed.minQuantity !== undefined || parsed.maxQuantity !== undefined
      ? {
          ...(parsed.minQuantity !== undefined && { min: parsed.minQuantity }),
          ...(parsed.maxQuantity !== undefined && { max: parsed.maxQuantity }),
        }
      : undefined;
  return {
    ...(parsed.categoryCodes !== undefined && {
      categoryCodes: parsed.categoryCodes,
    }),
    ...(geo !== undefined && { geo }),
    ...(parsed.pickupFrom !== undefined &&
      parsed.pickupTo !== undefined && {
        pickupWindow: { from: parsed.pickupFrom, to: parsed.pickupTo },
      }),
    ...(quantity !== undefined && { quantity }),
    ...(parsed.requiredHandlingStorageTags !== undefined && {
      requiredHandlingStorageTags: parsed.requiredHandlingStorageTags,
    }),
    ...(parsed.limit !== undefined && { limit: parsed.limit }),
    ...(parsed.cursor !== undefined && { cursor: parsed.cursor }),
  };
}
