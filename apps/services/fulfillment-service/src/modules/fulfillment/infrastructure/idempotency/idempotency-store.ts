import { AppError } from "@pantryloop/backend-common";
import { findPrivateData } from "@pantryloop/contracts";
import { hashPayload } from "../../domain/idempotency.ts";
import {
  idempotencyKeyRequired,
  idempotencyKeyReused,
} from "../../presentation/errors.ts";
import type { FulfillmentTx } from "../prisma/client.ts";
import type { Prisma } from "../prisma/generated/client.ts";

function assertKey(key: string): void {
  if (!key.trim() || key.length > 255) throw idempotencyKeyRequired();
}

function containsSensitive(value: unknown): boolean {
  if (findPrivateData(value).length > 0) return true;
  const ids = new Set([
    "id",
    "fulfillmentId",
    "reservationId",
    "donationId",
    "ngoOrganizationId",
    "donorOrganizationId",
    "collectorUserId",
    "claimedByOrgId",
    "partnerOrgId",
    "operatorUserId",
    "otpId",
  ]);
  const quantities = new Set([
    "reservedQuantity",
    "handedOverQuantity",
    "partnerCollectedQuantity",
    "deliveredQuantity",
    "recipientReceivedQuantity",
    "verifiedCompletedQuantity",
  ]);
  const codes = new Set([
    "fulfillmentMode",
    "status",
    "assignmentMode",
    "purpose",
    "step",
  ]);
  const timestamps = new Set(["createdAt", "updatedAt", "expiresAt"]);
  const uuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const decimal = /^(?:[1-9][0-9]{0,8}|0)(?:\.[0-9]{1,3})?$/;
  const visit = (item: unknown): boolean => {
    if (Array.isArray(item)) return item.some(visit);
    if (item === null || typeof item !== "object") return true;
    return Object.entries(item).some(([key, child]) => {
      if (ids.has(key))
        return (
          child !== null && (typeof child !== "string" || !uuid.test(child))
        );
      if (quantities.has(key))
        return (
          child !== null && (typeof child !== "string" || !decimal.test(child))
        );
      if (codes.has(key))
        return (
          typeof child !== "string" || !/^[A-Z][A-Z0-9_]{0,63}$/.test(child)
        );
      if (timestamps.has(key))
        return (
          typeof child !== "string" ||
          !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(child) ||
          !Number.isFinite(Date.parse(child))
        );
      if (key === "unitCode")
        return (
          typeof child !== "string" || !/^[A-Za-z0-9_.-]{1,32}$/.test(child)
        );
      if (key === "contentType")
        return (
          typeof child !== "string" ||
          !/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(child)
        );
      if (key === "isHeld" || key === "ok") return typeof child !== "boolean";
      if (key === "version" || key === "sizeBytes")
        return (
          typeof child !== "number" || !Number.isSafeInteger(child) || child < 0
        );
      if (key === "deliveryTask") return child !== null && visit(child);
      if (key === "assignments")
        return !Array.isArray(child) || child.some(visit);
      return true;
    });
  };
  return visit(value);
}

export class PrismaIdempotencyStore {
  private readonly tx: FulfillmentTx;
  constructor(tx: FulfillmentTx) {
    this.tx = tx;
  }

  async check(
    userId: string,
    key: string,
    payload: unknown,
  ): Promise<
    | { kind: "new"; payloadHash: string }
    | {
        kind: "replay";
        payloadHash: string;
        response: { status: number; body: unknown };
      }
  > {
    assertKey(key);
    const payloadHash = hashPayload(payload);
    const existing = await this.tx.idempotencyRecord.findUnique({
      where: { userId_key: { userId, key } },
    });
    if (!existing) return { kind: "new", payloadHash };
    if (existing.payloadHash !== payloadHash) throw idempotencyKeyReused();
    if (containsSensitive(existing.responseBody))
      throw new AppError(
        500,
        "UNSAFE_IDEMPOTENCY_RESPONSE",
        "Stored response cannot be replayed.",
      );
    return {
      kind: "replay",
      payloadHash,
      response: { status: existing.statusCode, body: existing.responseBody },
    };
  }

  async save(
    userId: string,
    key: string,
    payloadHash: string,
    statusCode: number,
    body: Prisma.InputJsonValue,
  ): Promise<void> {
    assertKey(key);
    if (containsSensitive(body))
      throw new AppError(
        500,
        "UNSAFE_IDEMPOTENCY_RESPONSE",
        "Sensitive response cannot be stored.",
      );
    await this.tx.idempotencyRecord.create({
      data: { userId, key, payloadHash, statusCode, responseBody: body },
    });
  }
}
