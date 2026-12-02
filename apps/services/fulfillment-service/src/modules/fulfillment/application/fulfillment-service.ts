import { randomInt, randomUUID } from "node:crypto";
import {
  AppError,
  badRequest,
  forbidden,
  notFound,
  type Logger,
} from "@pantryloop/backend-common";
import { z } from "zod";
import type { Actor, OwnerClients } from "../infrastructure/clients/ports.ts";
import type { FulfillmentPolicyConfig } from "../infrastructure/policy/policy-config.ts";
import type { EvidenceStorage } from "../infrastructure/storage/ports.ts";
import { validateAndStripEvidence } from "../infrastructure/storage/images.ts";
import { createOtpHasher } from "../infrastructure/otp/hmac-otp-hasher.ts";
import {
  asTransactionalClient,
  type FulfillmentTx,
} from "../infrastructure/prisma/client.ts";
import {
  PrismaClient,
  Prisma,
} from "../infrastructure/prisma/generated/client.ts";
import {
  createFulfillmentRepositories,
  activeMemberships,
  type FulfillmentAccess,
  type FulfillmentRow,
} from "../infrastructure/prisma/repositories.ts";
import type { ScopedRepositories } from "../infrastructure/prisma/scoped-repositories.ts";
import { UnitOfWork } from "../infrastructure/prisma/unit-of-work.ts";
import { PrismaAuditWriter } from "../infrastructure/audit/audit-writer.ts";
import { PrismaOutboxWriter } from "../infrastructure/outbox/outbox-writer.ts";
import { PrismaIdempotencyStore } from "../infrastructure/idempotency/idempotency-store.ts";
import {
  buildFulfillmentEvent,
  type FulfillmentEventType,
} from "../../../messaging/events.ts";
import {
  nextFulfillmentStatus,
  type FulfillmentAction,
} from "../domain/fulfillment-status.ts";
import {
  checkQuantityBound,
  requiresReconciliationReason,
} from "../domain/quantity-ledger.ts";
import { verifyOtp, type OtpPurpose } from "../domain/otp.ts";
import { recalculateHold } from "../domain/hold.ts";
import { canComplete } from "../domain/completion.ts";
import type { GrantPurpose } from "../domain/grant-decision.ts";
import * as errors from "../presentation/errors.ts";

export const statusSchema = z.enum([
  "CREATED",
  "COLLECTOR_DESIGNATED",
  "TASK_OPEN",
  "TASK_ASSIGNED",
  "OPERATOR_ACCEPTED",
  "PICKUP_CONFIRMED",
  "HANDED_OVER",
  "PICKED_UP",
  "DELIVERED",
  "RECEIPT_CONFIRMED",
  "COMPLETED",
  "CANCELLED",
  "FAILED_PICKUP",
  "FAILED_DELIVERY",
]);
export const modeSchema = z.enum(["NGO_SELF_PICKUP", "DELIVERY_PARTNER"]);
export interface FulfillmentServiceOptions {
  prisma: PrismaClient;
  clients: OwnerClients;
  policy: FulfillmentPolicyConfig;
  logger: Logger;
  otpSecret?: string;
  storage?: EvidenceStorage;
  now?: () => Date;
}
export type CommandName =
  | "collector"
  | "consents"
  | "otp"
  | "pickup-confirmation"
  | "handover"
  | "receipt"
  | "quantity-correction"
  | "incidents"
  | "resolve"
  | "failure"
  | "claim"
  | "assign"
  | "reassign"
  | "accept"
  | "decline"
  | "pickup"
  | "deliver"
  | "reopen";
export type CommandBody = {
  collectorUserId?: string | undefined;
  kind?: "DONOR_PICKUP_CONSENT" | "NGO_DROPOFF_CONSENT" | undefined;
  policyVersion?: string | undefined;
  purpose?: OtpPurpose | undefined;
  code?: string | undefined;
  quantity?: string | undefined;
  reason?: string | undefined;
  operatorUserId?: string | undefined;
  partnerOrgId?: string | undefined;
  incidentId?: string | undefined;
  outcome?: "RESUME" | "TERMINATE" | undefined;
  type?: string | undefined;
  stage?: "PICKUP" | "DELIVERY" | undefined;
};
type TxContext = {
  tx: FulfillmentTx;
  access: FulfillmentAccess;
  row: FulfillmentRow;
  owned: ScopedRepositories;
  correlationId: string;
};
type Outcome =
  | {
      body: Prisma.InputJsonObject;
      replayBody?: Prisma.InputJsonObject;
      error?: never;
    }
  | { error: AppError; body?: never; replayBody?: never };

export function fulfillmentView(row: FulfillmentRow) {
  return {
    id: row.id,
    reservationId: row.reservationId,
    donationId: row.donationId,
    ngoOrganizationId: row.ngoOrganizationId,
    donorOrganizationId: row.donorOrganizationId,
    fulfillmentMode: row.fulfillmentMode,
    status: row.status,
    isHeld: row.isHeld,
    version: row.version,
    collectorUserId: row.collectorUserId,
    unitCode: row.unitCode,
    reservedQuantity: row.reservedQuantity.toString(),
    handedOverQuantity: row.handedOverQuantity?.toString() ?? null,
    partnerCollectedQuantity: row.partnerCollectedQuantity?.toString() ?? null,
    deliveredQuantity: row.deliveredQuantity?.toString() ?? null,
    recipientReceivedQuantity:
      row.recipientReceivedQuantity?.toString() ?? null,
    verifiedCompletedQuantity:
      row.verifiedCompletedQuantity?.toString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    deliveryTask: row.deliveryTask
      ? {
          id: row.deliveryTask.id,
          claimedByOrgId: row.deliveryTask.claimedByOrgId,
          assignments: row.deliveryTask.assignments.map((a) => ({
            id: a.id,
            partnerOrgId: a.partnerOrgId,
            operatorUserId: a.operatorUserId,
            assignmentMode: a.assignmentMode,
          })),
        }
      : null,
  };
}

export class FulfillmentService {
  readonly options: FulfillmentServiceOptions;
  readonly now: () => Date;
  readonly uow;

  constructor(options: FulfillmentServiceOptions) {
    this.options = options;
    this.now = options.now ?? (() => new Date());
    this.uow = new UnitOfWork({
      client: asTransactionalClient(options.prisma),
      logger: options.logger,
      maxAttempts: 5,
      timeoutMs: 10000,
      factories: {
        repositories: createFulfillmentRepositories,
        audit: (tx) => new PrismaAuditWriter(tx),
        outbox: (tx) => new PrismaOutboxWriter(tx),
      },
    });
  }

  async access(actor: Actor): Promise<FulfillmentAccess> {
    const account = await this.options.clients.account(actor.userId);
    if (!account.active) throw forbidden();
    return {
      actor: { userId: actor.userId, platformAdmin: account.platformAdmin },
      memberships: await this.options.clients.memberships(actor.userId),
    };
  }

  context(
    tx: FulfillmentTx,
    access: FulfillmentAccess,
    row: FulfillmentRow,
    correlationId: string,
  ): TxContext {
    const repositories = createFulfillmentRepositories(tx);
    return {
      tx,
      access,
      row,
      correlationId,
      owned: repositories.forScope(
        repositories.fulfillments.scope(access, row),
      ),
    };
  }

  requireRole(
    ctx: TxContext,
    organizationId: string,
    roles: readonly string[],
  ): void {
    if (
      !activeMemberships(ctx.access).some(
        (m) => m.organizationId === organizationId && roles.includes(m.role),
      )
    )
      throw forbidden();
  }

  async emit(
    tx: FulfillmentTx,
    type: FulfillmentEventType,
    row: { id: string; version: number },
    payload: Readonly<Record<string, unknown>>,
    correlationId: string,
    causationId: string | null = null,
  ) {
    await new PrismaOutboxWriter(tx).add(
      buildFulfillmentEvent(
        type,
        row.id,
        { ...payload, aggregateVersion: row.version },
        correlationId,
        causationId,
        this.now(),
      ),
    );
  }

  async change(
    ctx: TxContext,
    action: FulfillmentAction,
    actor: string,
    reason?: string,
    data: Prisma.FulfillmentUpdateManyMutationInput = {},
  ) {
    const next = nextFulfillmentStatus(
      statusSchema.parse(ctx.row.status),
      action,
      modeSchema.parse(ctx.row.fulfillmentMode),
    );
    if (typeof next !== "string") throw errors.invalidStateTransition();
    if (
      ctx.row.isHeld &&
      ![
        "cancelUpstream",
        "terminateByIncident",
        "operatorDecline",
        "adminUnassign",
        "removeCollector",
      ].includes(action)
    )
      throw errors.fulfillmentOnHold();
    const updated = await ctx.tx.fulfillment.updateMany({
      where: { id: ctx.row.id, version: ctx.row.version },
      data: { ...data, status: next, version: { increment: 1 } },
    });
    if (updated.count !== 1) throw errors.invalidStateTransition();
    await ctx.tx.fulfillmentStatusHistory.create({
      data: {
        fulfillmentId: ctx.row.id,
        fromStatus: ctx.row.status,
        toStatus: next,
        actor,
        aggregateVersion: ctx.row.version + 1,
        ...(reason ? { reason } : {}),
        occurredAt: this.now(),
      },
    });
    ctx.row = {
      ...ctx.row,
      ...(await ctx.tx.fulfillment.findUniqueOrThrow({
        where: { id: ctx.row.id },
      })),
    };
  }

  async revoke(
    ctx: TxContext,
    reasonCode: string,
    userId?: string,
    purpose?: GrantPurpose,
  ) {
    const grants = await ctx.owned.grants.active({
      ...(userId ? { authorizedUserId: userId } : {}),
      ...(purpose ? { purpose } : {}),
    });
    for (const grant of grants) {
      await ctx.owned.grants.revoke(grant.id, this.now(), reasonCode);
      await this.emit(
        ctx.tx,
        "PickupDetailsRevoked",
        ctx.row,
        {
          grantId: grant.id,
          fulfillmentId: ctx.row.id,
          purpose: grant.purpose,
          reasonCode,
        },
        ctx.correlationId,
      );
    }
    await ctx.owned.otps.invalidate(this.now(), {
      ...(userId ? { authorizedUserId: userId } : {}),
      ...(purpose?.includes("PICKUP") ? { purpose: "PICKUP" } : {}),
    });
  }

  async grant(
    ctx: TxContext,
    purpose: GrantPurpose,
    organizationId: string,
    userId: string,
    consentId: string,
  ) {
    const ttl = this.options.policy.locationGrantTtlSeconds;
    if (ttl === undefined) throw errors.policyNotConfigured();
    await ctx.owned.grants.issue({
      purpose,
      organizationId,
      authorizedUserId: userId,
      consentRecordId: consentId,
      grantedAt: this.now(),
      expiresAt: new Date(this.now().getTime() + ttl * 1000),
    });
  }

  private assigned(ctx: TxContext) {
    const assignment = ctx.row.deliveryTask?.assignments[0];
    if (!assignment || assignment.operatorUserId !== ctx.access.actor.userId)
      throw forbidden();
    this.requireRole(ctx, assignment.partnerOrgId, ["DELIVERY_OPERATOR"]);
    return assignment;
  }

  async openIncident(
    ctx: TxContext,
    type: string,
    reason: string,
    actorUserId: string,
  ) {
    const incident = await ctx.owned.incidents.open({
      type,
      reason,
      openedByUserId: actorUserId,
    });
    await ctx.tx.fulfillment.update({
      where: { id: ctx.row.id },
      data: { isHeld: true, version: { increment: 1 } },
    });
    ctx.row = { ...ctx.row, isHeld: true, version: ctx.row.version + 1 };
    await this.revoke(ctx, "HOLD");
    await this.emit(
      ctx.tx,
      "IncidentOpened",
      ctx.row,
      { fulfillmentId: ctx.row.id, incidentId: incident.id, type },
      ctx.correlationId,
    );
    return incident;
  }

  async tryComplete(ctx: TxContext) {
    if (
      !canComplete({ ...ctx.row, status: statusSchema.parse(ctx.row.status) })
    )
      return;
    await this.change(ctx, "complete", ctx.access.actor.userId, undefined, {
      donationCompletedEmittedAt: this.now(),
    });
    await this.revoke(ctx, "COMPLETED");
    await this.emit(
      ctx.tx,
      "DonationCompleted",
      ctx.row,
      {
        completionId: ctx.row.id,
        fulfillmentId: ctx.row.id,
        donationId: ctx.row.donationId,
        reservationId: ctx.row.reservationId,
        verifiedQuantity: ctx.row.verifiedCompletedQuantity?.toString(),
        unitCode: ctx.row.unitCode,
      },
      ctx.correlationId,
    );
  }

  async command(
    actor: Actor,
    id: string,
    name: CommandName,
    body: CommandBody,
    key: string,
    correlationId: string,
    task = false,
  ) {
    const access = await this.access(actor);
    const competingAssignment =
      task && ["assign", "reassign", "claim"].includes(name);
    const expectedVersion = competingAssignment
      ? await this.uow.run(
          async ({ repositories }) =>
            (
              await repositories.fulfillments.task(
                access,
                id,
                ["claim", "assign"].includes(name),
              )
            ).version,
        )
      : undefined;
    let result: Outcome;
    try {
      result = await this.uow.run(
        async ({ tx, repositories, audit }): Promise<Outcome> => {
          const row = task
            ? await repositories.fulfillments.task(
                access,
                id,
                ["claim", "assign"].includes(name),
              )
            : await repositories.fulfillments.find(access, id);
          const ctx = this.context(tx, access, row, correlationId);
          const store = new PrismaIdempotencyStore(tx);
          const check = await store.check(actor.userId, key, {
            id,
            name,
            body,
          });
          if (check.kind === "replay")
            return {
              body: z.record(z.string(), z.json()).parse(check.response.body),
            };
          if (
            row.isHeld &&
            !["resolve", "incidents", "quantity-correction"].includes(name)
          )
            throw errors.fulfillmentOnHold();
          if (expectedVersion !== undefined && expectedVersion !== row.version)
            throw errors.assignmentConflict();
          let outcome: Outcome;
          if (
            [
              "claim",
              "assign",
              "reassign",
              "accept",
              "decline",
              "reopen",
            ].includes(name)
          ) {
            outcome = await this.assignment(ctx, name, body);
          } else if (
            [
              "handover",
              "pickup",
              "deliver",
              "receipt",
              "pickup-confirmation",
            ].includes(name)
          ) {
            outcome = await this.custody(ctx, name, body);
          } else {
            outcome = await this.other(ctx, name, body);
          }
          await audit.record({
            actor: actor.userId,
            action: `fulfillment.${name}`,
            resource: row.id,
            outcome: outcome.error ? "DENIED" : "SUCCESS",
            correlationId,
          });
          if (!outcome.error)
            await store.save(
              actor.userId,
              key,
              check.payloadHash,
              200,
              outcome.replayBody ?? outcome.body,
            );
          return outcome;
        },
      );
    } catch (error) {
      if (
        competingAssignment &&
        error instanceof Prisma.PrismaClientKnownRequestError &&
        ["P2002", "P2034"].includes(error.code)
      )
        throw errors.assignmentConflict();
      throw error;
    }
    if (result.error) throw result.error;
    return result.body;
  }

  private async assignment(
    ctx: TxContext,
    name: CommandName,
    body: CommandBody,
  ): Promise<Outcome> {
    const task = ctx.row.deliveryTask;
    if (!task || ctx.row.fulfillmentMode !== "DELIVERY_PARTNER")
      throw errors.invalidStateTransition();
    const current = task.assignments[0];
    const adminMemberships = activeMemberships(ctx.access).filter(
      (m) => m.role === "DELIVERY_ADMIN",
    );
    const claimOrganization =
      body.partnerOrgId ??
      (adminMemberships.length === 1
        ? adminMemberships[0]?.organizationId
        : undefined);
    const adminMember = adminMemberships.find((m) =>
      name === "claim"
        ? m.organizationId === claimOrganization
        : current
          ? m.organizationId === current.partnerOrgId
          : task.claimedByOrgId === null ||
            m.organizationId === task.claimedByOrgId,
    );
    if (name === "claim") {
      if (!claimOrganization && adminMemberships.length > 1)
        throw badRequest("Select a delivery organization to claim for.");
      if (!adminMember) throw forbidden();
      const enabled = this.options.policy.deliverySelfAssignmentEnabled;
      if (enabled === undefined) throw errors.policyNotConfigured();
      if (!enabled) throw forbidden();
      if (ctx.row.status !== "TASK_OPEN" || task.claimedByOrgId !== null)
        throw errors.assignmentConflict();
      const claimed = await ctx.owned.tasks.claim(
        task.id,
        adminMember.organizationId,
      );
      if (claimed.count !== 1) throw errors.assignmentConflict();
      await ctx.tx.fulfillment.update({
        where: { id: ctx.row.id },
        data: { version: { increment: 1 } },
      });
    } else if (name === "assign" || name === "reassign") {
      if (!ctx.access.actor.platformAdmin && !adminMember) throw forbidden();
      if (name === "assign" && ctx.row.status !== "TASK_OPEN")
        throw errors.assignmentConflict();
      if (
        name === "reassign" &&
        !["TASK_ASSIGNED", "OPERATOR_ACCEPTED"].includes(ctx.row.status)
      )
        throw errors.invalidStateTransition();
      const operator = z.uuid().parse(body.operatorUserId);
      const orgId =
        body.partnerOrgId ?? current?.partnerOrgId ?? task.claimedByOrgId;
      if (!orgId) throw badRequest("A delivery organization is required.");
      if (
        !ctx.access.actor.platformAdmin &&
        (adminMember?.organizationId !== orgId ||
          (name === "assign" && task.claimedByOrgId !== orgId))
      )
        throw forbidden();
      const memberships = await this.options.clients.memberships(operator);
      if (
        !memberships.some(
          (m) =>
            m.organizationId === orgId &&
            m.status === "ACTIVE" &&
            m.organizationStatus === "VERIFIED" &&
            m.organizationType === "DELIVERY_PARTNER" &&
            m.role === "DELIVERY_OPERATOR",
        )
      )
        throw forbidden();
      const previous = current?.operatorUserId ?? null;
      if (current) {
        await ctx.owned.assignments.end(
          current.id,
          this.now(),
          body.reason ?? "REASSIGNED",
        );
        await this.revoke(ctx, "REASSIGNED", current.operatorUserId);
      }
      await ctx.owned.assignments.create({
        deliveryTaskId: task.id,
        partnerOrgId: orgId,
        operatorUserId: operator,
        assignmentMode: ctx.access.actor.platformAdmin
          ? "ADMIN_ASSIGNED"
          : "SELF_ASSIGNED",
      });
      await this.change(
        ctx,
        name === "assign" ? "assignOperator" : "reassignOperator",
        ctx.access.actor.userId,
        body.reason,
      );
      await this.emit(
        ctx.tx,
        name === "assign" ? "DeliveryTaskAssigned" : "DeliveryTaskReassigned",
        ctx.row,
        name === "assign"
          ? {
              taskId: task.id,
              fulfillmentId: ctx.row.id,
              partnerOrgId: orgId,
              operatorUserId: operator,
              assignmentMode: ctx.access.actor.platformAdmin
                ? "ADMIN_ASSIGNED"
                : "SELF_ASSIGNED",
            }
          : {
              taskId: task.id,
              fulfillmentId: ctx.row.id,
              previousOperatorUserId: previous,
              newOperatorUserId: operator,
              reasonCode: "REASSIGNED",
            },
        ctx.correlationId,
      );
    } else if (name === "accept") {
      const assignment = this.assigned(ctx);
      await this.change(ctx, "operatorAccept", ctx.access.actor.userId);
      const consent = await ctx.owned.consents.latest("DONOR_PICKUP_CONSENT");
      if (consent)
        await this.grant(
          ctx,
          "DELIVERY_PICKUP_ADDRESS",
          assignment.partnerOrgId,
          assignment.operatorUserId,
          consent.id,
        );
    } else if (name === "decline") {
      const assignment = this.assigned(ctx);
      await ctx.owned.assignments.end(
        assignment.id,
        this.now(),
        body.reason ?? "DECLINED",
      );
      await this.change(
        ctx,
        "operatorDecline",
        ctx.access.actor.userId,
        body.reason,
      );
      await this.revoke(ctx, "DECLINED");
      await ctx.owned.tasks.unclaim(task.id);
      await this.emit(
        ctx.tx,
        "DeliveryTaskReassigned",
        ctx.row,
        {
          taskId: task.id,
          fulfillmentId: ctx.row.id,
          previousOperatorUserId: assignment.operatorUserId,
          newOperatorUserId: null,
          reasonCode: "DECLINED",
        },
        ctx.correlationId,
      );
    } else {
      if (!ctx.access.actor.platformAdmin) throw forbidden();
      await this.change(ctx, "reopen", ctx.access.actor.userId, body.reason);
    }
    return { body: await this.viewInTransaction(ctx) };
  }

  private otpPolicy() {
    const policy = this.options.policy.otp;
    if (!policy || !this.options.otpSecret || policy.format !== "NUMERIC_6")
      throw errors.policyNotConfigured();
    return { policy, hasher: createOtpHasher(this.options.otpSecret) };
  }

  private async checkOtp(
    ctx: TxContext,
    purpose: OtpPurpose,
    code: string,
  ): Promise<AppError | null> {
    const { hasher } = this.otpPolicy();
    const otp = await ctx.owned.otps.latest(purpose);
    if (!otp) return errors.otpInvalid();
    const result = verifyOtp(
      { ...otp, purpose },
      code,
      this.now(),
      hasher.compare,
    );
    if (result === "VERIFIED" || result === "OTP_INVALID")
      await ctx.owned.otps.attempt(otp.id, this.now(), result === "VERIFIED");
    if (result === "VERIFIED") return null;
    if (result === "OTP_EXPIRED") return errors.otpExpired();
    if (
      result === "OTP_ATTEMPTS_EXCEEDED" ||
      otp.attempts + 1 >= otp.maxAttempts
    )
      return errors.otpAttemptsExceeded();
    return errors.otpInvalid();
  }

  private async custody(
    ctx: TxContext,
    name: CommandName,
    body: CommandBody,
  ): Promise<Outcome> {
    if (ctx.row.isHeld) throw errors.fulfillmentOnHold();
    const donor = ["pickup-confirmation", "handover"].includes(name);
    if (donor)
      this.requireRole(ctx, ctx.row.donorOrganizationId, [
        "DONOR_ADMIN",
        "DONOR_STAFF",
      ]);
    else if (name === "receipt")
      this.requireRole(ctx, ctx.row.ngoOrganizationId, [
        "NGO_ADMIN",
        "NGO_STAFF",
      ]);
    else this.assigned(ctx);
    const action: FulfillmentAction =
      name === "pickup-confirmation"
        ? "confirmPickup"
        : name === "handover"
          ? "confirmHandover"
          : name === "pickup"
            ? "confirmPartnerPickup"
            : name === "deliver"
              ? "confirmDropoff"
              : "confirmReceipt";
    if (
      typeof nextFulfillmentStatus(
        statusSchema.parse(ctx.row.status),
        action,
        modeSchema.parse(ctx.row.fulfillmentMode),
      ) !== "string"
    )
      throw errors.invalidStateTransition();
    if (name === "pickup-confirmation" || name === "deliver") {
      const error = await this.checkOtp(
        ctx,
        name === "deliver" ? "DROPOFF" : "PICKUP",
        body.code ?? "",
      );
      if (error) return { error };
    }
    if (name === "pickup-confirmation") {
      await this.change(ctx, action, ctx.access.actor.userId);
      return { body: await this.viewInTransaction(ctx) };
    }
    const quantity = new Prisma.Decimal(
      z
        .string()
        .regex(/^\d{1,9}(\.\d{1,3})?$/)
        .parse(body.quantity),
    );
    const previous =
      name === "handover"
        ? ctx.row.reservedQuantity
        : name === "pickup"
          ? ctx.row.handedOverQuantity
          : name === "deliver"
            ? ctx.row.partnerCollectedQuantity
            : ctx.row.fulfillmentMode === "NGO_SELF_PICKUP"
              ? ctx.row.handedOverQuantity
              : ctx.row.deliveredQuantity;
    const bound =
      name === "pickup"
        ? ctx.row.handedOverQuantity
        : name === "deliver"
          ? ctx.row.partnerCollectedQuantity
          : ctx.row.reservedQuantity;
    if (!previous || !bound || checkQuantityBound(quantity, bound) !== "OK")
      throw errors.quantityOutOfRange();
    const discrepancy = requiresReconciliationReason(quantity, previous);
    if (discrepancy && !body.reason?.trim())
      throw errors.discrepancyReasonRequired();
    const data: Prisma.FulfillmentUpdateManyMutationInput =
      name === "handover"
        ? { handedOverQuantity: quantity }
        : name === "pickup"
          ? { partnerCollectedQuantity: quantity }
          : name === "deliver"
            ? { deliveredQuantity: quantity }
            : {
                recipientReceivedQuantity: quantity,
                verifiedCompletedQuantity: quantity,
              };
    await this.change(ctx, action, ctx.access.actor.userId, body.reason, data);
    if (discrepancy) {
      await this.emit(
        ctx.tx,
        "QuantityDiscrepancyReported",
        ctx.row,
        {
          fulfillmentId: ctx.row.id,
          stage:
            name === "handover"
              ? "HANDOVER"
              : name === "pickup"
                ? "PARTNER_PICKUP"
                : name === "deliver"
                  ? "DROPOFF"
                  : "RECEIPT",
          previousQuantity: previous.toString(),
          declaredQuantity: quantity.toString(),
          unitCode: ctx.row.unitCode,
        },
        ctx.correlationId,
      );
      const threshold = this.options.policy.materialDiscrepancyThreshold;
      if (
        threshold !== undefined &&
        previous.minus(quantity).abs().greaterThan(threshold)
      ) {
        await this.openIncident(
          ctx,
          "QUANTITY_DISCREPANCY",
          body.reason ?? "",
          ctx.access.actor.userId,
        );
      }
    }
    if (name === "handover" || name === "deliver")
      await this.revoke(
        ctx,
        name === "handover" ? "HANDOVER" : "DELIVERED",
        undefined,
        name === "deliver"
          ? "DELIVERY_DROPOFF_ADDRESS"
          : ctx.row.fulfillmentMode === "NGO_SELF_PICKUP"
            ? "SELF_PICKUP_ADDRESS"
            : "DELIVERY_PICKUP_ADDRESS",
      );
    if (name === "pickup") {
      const operator = this.assigned(ctx);
      await this.revoke(
        ctx,
        "PARTNER_PICKUP",
        undefined,
        "DELIVERY_PICKUP_ADDRESS",
      );
      const consent = await ctx.owned.consents.latest("NGO_DROPOFF_CONSENT");
      if (consent)
        await this.grant(
          ctx,
          "DELIVERY_DROPOFF_ADDRESS",
          operator.partnerOrgId,
          operator.operatorUserId,
          consent.id,
        );
    }
    const type =
      name === "receipt"
        ? "RecipientReceiptConfirmed"
        : name === "deliver"
          ? "FulfillmentDelivered"
          : "FulfillmentPickedUp";
    await this.emit(
      ctx.tx,
      type,
      ctx.row,
      name === "receipt"
        ? {
            fulfillmentId: ctx.row.id,
            reservationId: ctx.row.reservationId,
            recipientReceivedQuantity: quantity.toString(),
            unitCode: ctx.row.unitCode,
          }
        : {
            fulfillmentId: ctx.row.id,
            quantity: quantity.toString(),
            unitCode: ctx.row.unitCode,
            ...(name === "deliver"
              ? {}
              : {
                  custodyKind:
                    name === "handover" ? "DONOR_HANDOVER" : "PARTNER_PICKUP",
                }),
          },
      ctx.correlationId,
    );
    await this.tryComplete(ctx);
    return { body: await this.viewInTransaction(ctx) };
  }

  private async other(
    ctx: TxContext,
    name: CommandName,
    body: CommandBody,
  ): Promise<Outcome> {
    const actor = ctx.access.actor;
    if (
      ctx.row.isHeld &&
      !["resolve", "incidents", "quantity-correction"].includes(name)
    )
      throw errors.fulfillmentOnHold();
    if (name === "collector") {
      this.requireRole(ctx, ctx.row.ngoOrganizationId, [
        "NGO_ADMIN",
        "NGO_STAFF",
      ]);
      const authorization = await ctx.tx.pickupAuthorization.findUnique({
        where: { reservationId: ctx.row.reservationId },
      });
      if (!authorization) throw errors.pickupNotAuthorized();
      const collector = z.uuid().parse(body.collectorUserId);
      if (
        !(await this.options.clients.memberships(collector)).some(
          (m) =>
            m.organizationId === ctx.row.ngoOrganizationId &&
            m.status === "ACTIVE" &&
            m.organizationStatus === "VERIFIED" &&
            ["NGO_ADMIN", "NGO_STAFF"].includes(m.role),
        )
      )
        throw forbidden();
      const action =
        ctx.row.status === "COLLECTOR_DESIGNATED"
          ? "replaceCollector"
          : "designateCollector";
      await this.revoke(ctx, "COLLECTOR_REPLACED");
      await this.change(ctx, action, actor.userId, undefined, {
        collectorUserId: collector,
      });
      const consent = await ctx.owned.consents.record({
        userId: actor.userId,
        kind: "DONOR_APPROVAL_REFERENCE",
        purpose: "SELF_PICKUP_ADDRESS",
        policyVersion: authorization.policyVersion,
      });
      await this.grant(
        ctx,
        "SELF_PICKUP_ADDRESS",
        ctx.row.ngoOrganizationId,
        collector,
        consent.id,
      );
    } else if (name === "consents") {
      if (
        ctx.row.fulfillmentMode !== "DELIVERY_PARTNER" ||
        ["COMPLETED", "CANCELLED", "FAILED_DELIVERY"].includes(ctx.row.status)
      )
        throw errors.invalidStateTransition();
      const pickup = body.kind === "DONOR_PICKUP_CONSENT";
      this.requireRole(
        ctx,
        pickup ? ctx.row.donorOrganizationId : ctx.row.ngoOrganizationId,
        pickup ? ["DONOR_ADMIN", "DONOR_STAFF"] : ["NGO_ADMIN", "NGO_STAFF"],
      );
      await ctx.owned.consents.record({
        userId: actor.userId,
        kind: z
          .enum(["DONOR_PICKUP_CONSENT", "NGO_DROPOFF_CONSENT"])
          .parse(body.kind),
        purpose: pickup
          ? "DELIVERY_PICKUP_ADDRESS"
          : "DELIVERY_DROPOFF_ADDRESS",
        policyVersion: z
          .string()
          .trim()
          .min(1)
          .max(64)
          .parse(body.policyVersion),
      });
    } else if (name === "otp") {
      const { policy, hasher } = this.otpPolicy();
      const purpose = z.enum(["PICKUP", "DROPOFF"]).parse(body.purpose);
      if (purpose === "PICKUP") {
        if (ctx.row.fulfillmentMode === "NGO_SELF_PICKUP") {
          if (
            ctx.row.collectorUserId !== actor.userId ||
            ctx.row.status !== "COLLECTOR_DESIGNATED"
          )
            throw forbidden();
        } else {
          this.assigned(ctx);
          if (ctx.row.status !== "OPERATOR_ACCEPTED")
            throw errors.invalidStateTransition();
        }
      } else {
        this.requireRole(ctx, ctx.row.ngoOrganizationId, [
          "NGO_ADMIN",
          "NGO_STAFF",
        ]);
        if (
          ctx.row.fulfillmentMode !== "DELIVERY_PARTNER" ||
          ctx.row.status !== "PICKED_UP"
        )
          throw errors.invalidStateTransition();
      }
      await ctx.owned.otps.invalidate(this.now(), { purpose });
      const code = randomInt(0, 1000000).toString().padStart(6, "0");
      const otp = await ctx.owned.otps.issue({
        authorizedUserId: actor.userId,
        purpose,
        codeHash: hasher.hash(code),
        issuedAt: this.now(),
        expiresAt: new Date(this.now().getTime() + policy.ttlSeconds * 1000),
        maxAttempts: policy.maxAttempts,
      });
      const replayBody = {
        otpId: otp.id,
        purpose,
        expiresAt: otp.expiresAt.toISOString(),
      };
      return { body: { ...replayBody, code }, replayBody };
    } else if (name === "incidents") {
      if (
        ["COMPLETED", "CANCELLED", "FAILED_DELIVERY"].includes(ctx.row.status)
      )
        throw errors.invalidStateTransition();
      await this.openIncident(
        ctx,
        z
          .enum([
            "FOOD_SAFETY_CONCERN",
            "QUANTITY_DISCREPANCY",
            "FAILED_PICKUP",
            "FAILED_DELIVERY",
            "OPERATOR_UNAVAILABLE",
            "UPSTREAM_CANCELLED_AFTER_CUSTODY",
            "OTHER",
          ])
          .parse(body.type),
        z.string().trim().min(1).parse(body.reason),
        actor.userId,
      );
    } else if (name === "resolve") {
      if (!actor.platformAdmin) throw forbidden();
      const incident = await ctx.owned.incidents.findOpen(
        z.uuid().parse(body.incidentId),
      );
      if (!incident) throw notFound();
      const outcome = z.enum(["RESUME", "TERMINATE"]).parse(body.outcome);
      const reason = z.string().trim().min(1).parse(body.reason);
      if (outcome === "TERMINATE" && ctx.row.status !== "CANCELLED") {
        await this.change(ctx, "terminateByIncident", actor.userId, reason);
        await this.endAssignments(ctx, "TERMINATED");
        await this.revoke(ctx, "TERMINATED");
      }
      await ctx.owned.incidents.resolve(incident.id, {
        resolvedAt: this.now(),
        resolvedByUserId: actor.userId,
        outcome,
        resolutionReason: reason,
      });
      const remaining = await ctx.owned.incidents.countOpen();
      const held = recalculateHold(remaining, ctx.row.donationPaused);
      await ctx.tx.fulfillment.update({
        where: { id: ctx.row.id },
        data: { isHeld: held, version: { increment: 1 } },
      });
      ctx.row = { ...ctx.row, isHeld: held, version: ctx.row.version + 1 };
      await this.emit(
        ctx.tx,
        "IncidentResolved",
        ctx.row,
        { fulfillmentId: ctx.row.id, incidentId: incident.id, outcome },
        ctx.correlationId,
      );
      await this.tryComplete(ctx);
    } else if (name === "failure") {
      const delivery = body.stage === "DELIVERY";
      if (delivery) this.assigned(ctx);
      else if (
        ctx.row.collectorUserId !== actor.userId &&
        ctx.row.deliveryTask?.assignments[0]?.operatorUserId !== actor.userId
      ) {
        this.requireRole(ctx, ctx.row.donorOrganizationId, [
          "DONOR_ADMIN",
          "DONOR_STAFF",
        ]);
      }
      const reason = z.string().trim().min(1).parse(body.reason);
      await this.change(
        ctx,
        delivery ? "reportFailedDelivery" : "reportFailedPickup",
        actor.userId,
        reason,
      );
      await this.endAssignments(ctx, "FAILED");
      await this.revoke(ctx, "FAILED");
      await this.openIncident(
        ctx,
        delivery ? "FAILED_DELIVERY" : "FAILED_PICKUP",
        reason,
        actor.userId,
      );
    } else if (name === "quantity-correction") {
      if (!actor.platformAdmin) throw forbidden();
      if (ctx.row.status !== "COMPLETED" || !ctx.row.verifiedCompletedQuantity)
        throw errors.invalidStateTransition();
      const quantity = new Prisma.Decimal(
        z
          .string()
          .regex(/^\d{1,9}(\.\d{1,3})?$/)
          .parse(body.quantity),
      );
      if (checkQuantityBound(quantity, ctx.row.reservedQuantity) !== "OK")
        throw errors.quantityOutOfRange();
      const reason = z.string().trim().min(1).parse(body.reason);
      const before = ctx.row.verifiedCompletedQuantity;
      await ctx.owned.adjustments.append({
        beforeValue: before,
        afterValue: quantity,
        actorUserId: actor.userId,
        reason,
      });
      await ctx.tx.fulfillment.update({
        where: { id: ctx.row.id },
        data: {
          verifiedCompletedQuantity: quantity,
          version: { increment: 1 },
        },
      });
      ctx.row = {
        ...ctx.row,
        verifiedCompletedQuantity: quantity,
        version: ctx.row.version + 1,
      };
      await this.emit(
        ctx.tx,
        "VerifiedQuantityCorrected",
        ctx.row,
        {
          fulfillmentId: ctx.row.id,
          beforeValue: before.toString(),
          afterValue: quantity.toString(),
          unitCode: ctx.row.unitCode,
        },
        ctx.correlationId,
      );
    } else throw badRequest("Unknown fulfillment operation.");
    return { body: await this.viewInTransaction(ctx) };
  }

  async endAssignments(ctx: TxContext, reason: string) {
    if (ctx.row.deliveryTask) {
      await ctx.owned.assignments.endAll(this.now(), reason);
      await ctx.owned.tasks.unclaim(ctx.row.deliveryTask.id);
    }
  }

  private async viewInTransaction(
    ctx: TxContext,
  ): Promise<Prisma.InputJsonObject> {
    const row = await ctx.tx.fulfillment.findUniqueOrThrow({
      where: { id: ctx.row.id },
      include: {
        deliveryTask: {
          include: { assignments: { where: { endedAt: null } } },
        },
      },
    });
    return fulfillmentView(row);
  }

  async uploadEvidence(
    actor: Actor,
    id: string,
    key: string,
    input: { bytes: Buffer; contentType: string; step: string },
    correlationId: string,
  ) {
    const policy = this.options.policy.evidence;
    if (!policy || !this.options.storage) throw errors.policyNotConfigured();
    const access = await this.access(actor);
    await this.uow.run(({ repositories }) =>
      repositories.fulfillments.find(access, id),
    );
    const cleaned = await validateAndStripEvidence(
      input.bytes,
      input.contentType,
      policy,
    );
    const storageKey = randomUUID();
    await this.options.storage.put({
      key: storageKey,
      bytes: cleaned.bytes,
      contentType: cleaned.contentType,
    });
    try {
      const result = await this.uow.run(async ({ tx, repositories, audit }) => {
        const row = await repositories.fulfillments.find(
          await this.access(actor),
          id,
        );
        const owned = repositories.forScope(
          repositories.fulfillments.scope(access, row),
        );
        const store = new PrismaIdempotencyStore(tx);
        const check = await store.check(actor.userId, key, {
          id,
          step: input.step,
          contentHash: cleaned.contentHash,
        });
        if (check.kind === "replay")
          return { replay: true as const, body: check.response.body };
        const item = await owned.evidence.append({
          step: input.step,
          storageKey,
          contentType: cleaned.contentType,
          sizeBytes: cleaned.bytes.length,
          contentHash: cleaned.contentHash,
          uploadedByUserId: actor.userId,
        });
        const body = {
          id: item.id,
          step: item.step,
          contentType: item.contentType,
          sizeBytes: item.sizeBytes,
        };
        await store.save(actor.userId, key, check.payloadHash, 200, body);
        await audit.record({
          actor: actor.userId,
          action: "fulfillment.evidence",
          resource: id,
          outcome: "SUCCESS",
          correlationId,
        });
        return { replay: false as const, body };
      });
      if (result.replay) await this.options.storage.remove(storageKey);
      return result.body;
    } catch (error) {
      await this.options.storage.remove(storageKey);
      throw error;
    }
  }
}
