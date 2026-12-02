import { z } from "zod";
import { badRequest, forbidden, notFound } from "@pantryloop/backend-common";
import type { Actor } from "../infrastructure/clients/ports.ts";
import {
  partyInclude,
  visibility,
  activeMemberships,
} from "../infrastructure/prisma/repositories.ts";
import type { Prisma } from "../infrastructure/prisma/generated/client.ts";
import { FulfillmentService, fulfillmentView } from "./fulfillment-service.ts";
import * as errors from "../presentation/errors.ts";

const cursorSchema = z
  .object({
    id: z.uuid(),
    createdAt: z.iso.datetime(),
    aggregateVersion: z.number().int().positive().optional(),
  })
  .strict();
export interface ListQuery {
  cursor?: string | undefined;
  limit?: number | undefined;
  status?: string | undefined;
}
function page(service: FulfillmentService, query: ListQuery) {
  let cursor: z.output<typeof cursorSchema> | undefined;
  if (query.cursor) {
    try {
      cursor = cursorSchema.parse(
        JSON.parse(Buffer.from(query.cursor, "base64url").toString("utf8")),
      );
    } catch (error) {
      if (!(error instanceof SyntaxError || error instanceof z.ZodError))
        throw error;
      throw badRequest("The pagination cursor is invalid.");
    }
  }
  return {
    cursor,
    limit: Math.min(
      query.limit ?? service.options.policy.listDefaultLimit,
      service.options.policy.listMaxLimit,
    ),
  };
}
function after(
  cursor: z.output<typeof cursorSchema> | undefined,
): Prisma.FulfillmentWhereInput {
  return cursor
    ? {
        OR: [
          { createdAt: { lt: new Date(cursor.createdAt) } },
          { createdAt: new Date(cursor.createdAt), id: { lt: cursor.id } },
        ],
      }
    : {};
}
export function snapshot(row: Parameters<typeof fulfillmentView>[0]) {
  return {
    fulfillmentId: row.id,
    reservationId: row.reservationId,
    donationId: row.donationId,
    status: row.status,
    fulfillmentMode: row.fulfillmentMode,
    isHeld: row.isHeld,
    reservedQuantity: row.reservedQuantity.toString(),
    handedOverQuantity: row.handedOverQuantity?.toString() ?? null,
    partnerCollectedQuantity: row.partnerCollectedQuantity?.toString() ?? null,
    deliveredQuantity: row.deliveredQuantity?.toString() ?? null,
    recipientReceivedQuantity:
      row.recipientReceivedQuantity?.toString() ?? null,
    verifiedCompletedQuantity:
      row.verifiedCompletedQuantity?.toString() ?? null,
    unitCode: row.unitCode,
    completionId: row.donationCompletedEmittedAt ? row.id : null,
    aggregateVersion: row.version,
  };
}
export function taskView(row: Parameters<typeof fulfillmentView>[0]) {
  if (!row.deliveryTask) throw notFound();
  return {
    id: row.deliveryTask.id,
    fulfillmentId: row.id,
    donationId: row.donationId,
    status: row.status,
    isHeld: row.isHeld,
    reservedQuantity: row.reservedQuantity.toString(),
    unitCode: row.unitCode,
    claimedByOrgId: row.deliveryTask.claimedByOrgId,
    foodSummary: row.foodSummary,
    pickupLocality: row.pickupLocality,
    collectionDeadline: row.collectionDeadline?.toISOString() ?? null,
    assignments: row.deliveryTask.assignments.map((a) => ({
      id: a.id,
      partnerOrgId: a.partnerOrgId,
      operatorUserId: a.operatorUserId,
      assignmentMode: a.assignmentMode,
    })),
    createdAt: row.createdAt.toISOString(),
  };
}
export async function listFulfillments(
  service: FulfillmentService,
  actor: Actor | null,
  query: ListQuery,
  tasks = false,
) {
  const { cursor, limit } = page(service, query);
  const access = actor ? await service.access(actor) : null;
  if (
    tasks &&
    access &&
    !access.actor.platformAdmin &&
    !activeMemberships(access).some((m) =>
      ["DELIVERY_ADMIN", "DELIVERY_OPERATOR"].includes(m.role),
    )
  )
    throw forbidden();
  let allowed: Prisma.FulfillmentWhereInput = access ? visibility(access) : {};
  if (tasks && access && !access.actor.platformAdmin) {
    const hasAdminRole = activeMemberships(access).some(
      (m) => m.role === "DELIVERY_ADMIN",
    );
    allowed = {
      OR: [allowed, ...(hasAdminRole ? [{ status: "TASK_OPEN" }] : [])],
    };
  }
  const rows = await service.options.prisma.fulfillment.findMany({
    where: {
      AND: [
        allowed,
        after(cursor),
        ...(tasks ? [{ fulfillmentMode: "DELIVERY_PARTNER" }] : []),
        ...(query.status ? [{ status: query.status }] : []),
      ],
    },
    include: partyInclude,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: limit + 1,
  });
  const selected = rows.slice(0, limit);
  const last = selected.at(-1);
  return {
    items: selected.map((row) =>
      actor === null
        ? snapshot(row)
        : tasks
          ? taskView(row)
          : fulfillmentView(row),
    ),
    nextCursor:
      rows.length > limit && last
        ? Buffer.from(
            JSON.stringify({
              id: last.id,
              createdAt: last.createdAt.toISOString(),
            }),
          ).toString("base64url")
        : null,
  };
}
export async function readFulfillment(
  service: FulfillmentService,
  actor: Actor,
  id: string,
  area = "detail",
  task = false,
  query: ListQuery = {},
) {
  const access = await service.access(actor);
  const { cursor, limit } = page(service, query);
  const nextCursor = (
    rows: readonly { id: string; createdAt: Date; aggregateVersion?: number }[],
  ) => {
    const last = rows.slice(0, limit).at(-1);
    return rows.length > limit && last
      ? Buffer.from(
          JSON.stringify({
            id: last.id,
            createdAt: last.createdAt.toISOString(),
            ...(last.aggregateVersion === undefined
              ? {}
              : { aggregateVersion: last.aggregateVersion }),
          }),
        ).toString("base64url")
      : null;
  };
  return service.uow.run(async ({ tx, repositories }) => {
    const row = task
      ? await repositories.fulfillments.task(access, id, true)
      : await repositories.fulfillments.find(access, id);
    const owned = repositories.forScope(
      repositories.fulfillments.scope(access, row),
    );
    if (task) return taskView(row);
    if (area === "incidents") {
      const rows = await owned.incidents.list({
        take: limit + 1,
        ...(cursor
          ? {
              where: {
                OR: [
                  { openedAt: { gt: new Date(cursor.createdAt) } },
                  {
                    openedAt: new Date(cursor.createdAt),
                    id: { gt: cursor.id },
                  },
                ],
              },
            }
          : {}),
      });
      return {
        nextCursor: nextCursor(
          rows.map((i) => ({ id: i.id, createdAt: i.openedAt })),
        ),
        items: rows.slice(0, limit).map((i) => ({
          id: i.id,
          type: i.type,
          reason: i.reason,
          openedByUserId: i.openedByUserId,
          openedAt: i.openedAt.toISOString(),
          resolvedByUserId: i.resolvedByUserId,
          resolvedAt: i.resolvedAt?.toISOString() ?? null,
          outcome: i.outcome,
          resolutionReason: i.resolutionReason,
        })),
      };
    }
    if (area === "evidence") {
      const policy = service.options.policy.evidence;
      const storage = service.options.storage;
      if (!policy || !storage) throw errors.policyNotConfigured();
      const items = await owned.evidence.list({
        take: limit + 1,
        ...(cursor
          ? {
              where: {
                OR: [
                  { uploadedAt: { gt: new Date(cursor.createdAt) } },
                  {
                    uploadedAt: new Date(cursor.createdAt),
                    id: { gt: cursor.id },
                  },
                ],
              },
            }
          : {}),
      });
      return {
        nextCursor: nextCursor(
          items.map((i) => ({ id: i.id, createdAt: i.uploadedAt })),
        ),
        items: await Promise.all(
          items.slice(0, limit).map(async (i) => ({
            id: i.id,
            step: i.step,
            contentType: i.contentType,
            sizeBytes: i.sizeBytes,
            uploadedAt: i.uploadedAt.toISOString(),
            signedUrl: await storage.signedUrl(
              i.storageKey,
              policy.signedUrlTtlSeconds,
            ),
          })),
        ),
      };
    }
    if (area === "history" && cursor && cursor.aggregateVersion === undefined)
      throw badRequest("The history cursor is invalid.");
    const historyCursor =
      area === "history" && cursor
        ? {
            ...cursor,
            aggregateVersion: z
              .number()
              .int()
              .positive()
              .parse(cursor.aggregateVersion),
          }
        : undefined;
    const historyQuery: Prisma.FulfillmentStatusHistoryFindManyArgs = {
      where: {
        fulfillmentId: row.id,
        ...(historyCursor
          ? {
              OR: [
                { occurredAt: { gt: new Date(historyCursor.createdAt) } },
                {
                  occurredAt: new Date(historyCursor.createdAt),
                  aggregateVersion: { gt: historyCursor.aggregateVersion },
                },
                {
                  occurredAt: new Date(historyCursor.createdAt),
                  aggregateVersion: historyCursor.aggregateVersion,
                  id: { gt: historyCursor.id },
                },
              ],
            }
          : {}),
      },
      orderBy: [
        { occurredAt: "asc" },
        { aggregateVersion: "asc" },
        { id: "asc" },
      ],
      ...(area === "history"
        ? { take: limit + 1 }
        : { distinct: ["toStatus"] }),
    };
    const history = await tx.fulfillmentStatusHistory.findMany(historyQuery);
    const milestones = (
      area === "history" ? history.slice(0, limit) : history
    ).map((h) => ({
      id: h.id,
      actor: h.actor,
      fromStatus: h.fromStatus,
      toStatus: h.toStatus,
      reason: h.reason,
      occurredAt: h.occurredAt.toISOString(),
    }));
    if (area === "history")
      return {
        items: milestones,
        nextCursor: nextCursor(
          history.map((h) => ({
            id: h.id,
            createdAt: h.occurredAt,
            aggregateVersion: h.aggregateVersion,
          })),
        ),
      };
    if (area === "tracking")
      return {
        fulfillmentId: row.id,
        currentStage: row.status,
        isHeld: row.isHeld,
        milestones,
        quantities: {
          reserved: row.reservedQuantity.toString(),
          handedOver: row.handedOverQuantity?.toString() ?? null,
          partnerCollected: row.partnerCollectedQuantity?.toString() ?? null,
          delivered: row.deliveredQuantity?.toString() ?? null,
          recipientReceived: row.recipientReceivedQuantity?.toString() ?? null,
          verifiedCompleted: row.verifiedCompletedQuantity?.toString() ?? null,
          unitCode: row.unitCode,
        },
      };
    return fulfillmentView(row);
  });
}
