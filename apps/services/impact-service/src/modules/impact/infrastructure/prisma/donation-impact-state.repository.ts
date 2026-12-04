// DonationImpactState persistence (task 4.2). Every aggregate read takes RoleScope as
// a mandatory argument (SEC-001-style enforced-by-signature scoping, mirroring the
// PL-003 TenantScope pattern). Quantities stay in separate columns (FR-003).
import type {
  DonationFunnelState,
  Quantity,
  SourceEventType,
} from "../../domain/funnel-state.ts";
import type { ReportFilter } from "../../domain/report-filter.ts";
import type { RoleScope } from "../../domain/role-scope.ts";
import type { ImpactTx } from "./client.ts";
import { Prisma } from "./generated/client.ts";

type Row = Prisma.DonationImpactStateGetPayload<Record<string, never>>;

const quantity = (
  amount: Prisma.Decimal | null,
  unitCode: string | null,
): Quantity | undefined =>
  amount === null || unitCode === null
    ? undefined
    : { amount: amount.toString(), unitCode };

export function toState(row: Row): DonationFunnelState {
  const pending = row.pendingDiscrepancy as {
    correctedQuantity: Quantity;
    reasonCode: string;
  } | null;
  const listed = quantity(row.listedQuantity, row.listedUnitCode);
  const reserved = quantity(row.reservedQuantity, row.reservedUnitCode);
  const handedOver = quantity(row.handedOverQuantity, row.handedOverUnitCode);
  const partnerCollected = quantity(
    row.partnerCollectedQuantity,
    row.partnerCollectedUnitCode,
  );
  const delivered = quantity(row.deliveredQuantity, row.deliveredUnitCode);
  const recipientConfirmed = quantity(
    row.recipientConfirmedQuantity,
    row.recipientConfirmedUnitCode,
  );
  const verifiedCompleted = quantity(
    row.verifiedCompletedQuantity,
    row.verifiedCompletedUnitCode,
  );
  return {
    donationId: row.donationId,
    donorOrganizationId: row.donorOrganizationId,
    ...(row.ngoOrganizationId !== null && {
      ngoOrganizationId: row.ngoOrganizationId,
    }),
    ...(row.deliveryOrganizationId !== null && {
      deliveryOrganizationId: row.deliveryOrganizationId,
    }),
    ...(row.reservationId !== null && { reservationId: row.reservationId }),
    ...(row.fulfillmentMode !== null && {
      fulfillmentMode: row.fulfillmentMode,
    }),
    ...(row.categoryCode !== null && { categoryCode: row.categoryCode }),
    ...(row.localityLabel !== null && { localityLabel: row.localityLabel }),
    ...(row.approxGridCell !== null && { approxGridCell: row.approxGridCell }),
    ...(listed !== undefined && { listedQuantity: listed }),
    ...(reserved !== undefined && { reservedQuantity: reserved }),
    ...(handedOver !== undefined && { handedOverQuantity: handedOver }),
    ...(partnerCollected !== undefined && {
      partnerCollectedQuantity: partnerCollected,
    }),
    ...(delivered !== undefined && { deliveredQuantity: delivered }),
    ...(recipientConfirmed !== undefined && {
      recipientConfirmedQuantity: recipientConfirmed,
    }),
    ...(verifiedCompleted !== undefined && {
      verifiedCompletedQuantity: verifiedCompleted,
    }),
    completionOutcome: row.completionOutcome,
    ...(row.publishedAt !== null && {
      publishedAtUtc: row.publishedAt.toISOString(),
    }),
    ...(row.completedAt !== null && {
      completedAtUtc: row.completedAt.toISOString(),
    }),
    ...(pending !== null && { pendingDiscrepancy: pending }),
    lastAppliedVersions: row.lastAppliedVersions as Readonly<
      Partial<Record<SourceEventType, number>>
    >,
  };
}

export interface AggregateTotals {
  readonly listedQuantitySum: string;
  readonly reservedQuantitySum: string;
  readonly handedOverQuantitySum: string;
  readonly partnerCollectedQuantitySum: string;
  readonly deliveredQuantitySum: string;
  readonly recipientConfirmedQuantitySum: string;
  readonly verifiedCompletedQuantitySum: string;
  readonly completedDonationCount: number;
  readonly unreconciledDonationCount: number;
}

export class DonationImpactStateRepository {
  private readonly tx: ImpactTx;

  constructor(tx: ImpactTx) {
    this.tx = tx;
  }

  async findByDonationId(
    donationId: string,
  ): Promise<DonationFunnelState | undefined> {
    const row = await this.tx.donationImpactState.findUnique({
      where: { donationId },
    });
    return row === null ? undefined : toState(row);
  }

  async findByReservationId(
    reservationId: string,
  ): Promise<DonationFunnelState | undefined> {
    const row = await this.tx.donationImpactState.findFirst({
      where: { reservationId },
    });
    return row === null ? undefined : toState(row);
  }

  /** Serializes concurrent consumers of one donation inside the transaction. */
  async lockDonation(donationId: string): Promise<void> {
    await this.tx
      .$executeRaw`SELECT "donation_id" FROM "impact"."donation_impact_state" WHERE "donation_id" = ${donationId}::uuid FOR UPDATE`;
  }

  /** Scope-mandatory row listing for the shared fold path (FR-025). */
  async listForScope(
    scope: RoleScope,
    filter: ReportFilter,
    audience: "DONOR" | "NGO" | "DELIVERY" | "ANY",
    limit = 10_000,
  ): Promise<DonationFunnelState[]> {
    const where = buildWhere(scope, filter, audience);
    if (where === "EMPTY_SCOPE") return [];
    const rows = await this.tx.donationImpactState.findMany({
      where,
      orderBy: [{ publishedAt: "desc" }, { donationId: "desc" }],
      take: limit,
    });
    return rows.map(toState);
  }

  /** Cursor page of rows with the given completion outcome (API-006). */
  async pageByOutcome(
    scope: RoleScope,
    filter: ReportFilter,
    outcome: "COMPLETED" | "UNRECONCILED",
    page: {
      readonly limit: number;
      readonly cursor?: { readonly donationId: string } | undefined;
    },
  ): Promise<DonationFunnelState[]> {
    const where = buildWhere(scope, filter, "ANY");
    if (where === "EMPTY_SCOPE") return [];
    const rows = await this.tx.donationImpactState.findMany({
      where: {
        AND: [
          where,
          { completionOutcome: outcome },
          ...(page.cursor === undefined
            ? []
            : [{ donationId: { lt: page.cursor.donationId } }]),
        ],
      },
      orderBy: { donationId: "desc" },
      take: page.limit,
    });
    return rows.map(toState);
  }

  /** Row-level idempotent write of a full funnel state (replay-safe projection). */
  async upsertFromEvent(state: DonationFunnelState): Promise<void> {
    const data = {
      donorOrganizationId: state.donorOrganizationId,
      ngoOrganizationId: state.ngoOrganizationId ?? null,
      deliveryOrganizationId: state.deliveryOrganizationId ?? null,
      reservationId: state.reservationId ?? null,
      fulfillmentMode: state.fulfillmentMode ?? null,
      categoryCode: state.categoryCode ?? null,
      localityLabel: state.localityLabel ?? null,
      approxGridCell: state.approxGridCell ?? null,
      listedQuantity: state.listedQuantity?.amount ?? null,
      listedUnitCode: state.listedQuantity?.unitCode ?? null,
      reservedQuantity: state.reservedQuantity?.amount ?? null,
      reservedUnitCode: state.reservedQuantity?.unitCode ?? null,
      handedOverQuantity: state.handedOverQuantity?.amount ?? null,
      handedOverUnitCode: state.handedOverQuantity?.unitCode ?? null,
      partnerCollectedQuantity: state.partnerCollectedQuantity?.amount ?? null,
      partnerCollectedUnitCode:
        state.partnerCollectedQuantity?.unitCode ?? null,
      deliveredQuantity: state.deliveredQuantity?.amount ?? null,
      deliveredUnitCode: state.deliveredQuantity?.unitCode ?? null,
      recipientConfirmedQuantity:
        state.recipientConfirmedQuantity?.amount ?? null,
      recipientConfirmedUnitCode:
        state.recipientConfirmedQuantity?.unitCode ?? null,
      verifiedCompletedQuantity:
        state.verifiedCompletedQuantity?.amount ?? null,
      verifiedCompletedUnitCode:
        state.verifiedCompletedQuantity?.unitCode ?? null,
      completionOutcome: state.completionOutcome,
      publishedAt:
        state.publishedAtUtc === undefined
          ? null
          : new Date(state.publishedAtUtc),
      completedAt:
        state.completedAtUtc === undefined
          ? null
          : new Date(state.completedAtUtc),
      pendingDiscrepancy:
        state.pendingDiscrepancy === undefined
          ? Prisma.DbNull
          : {
              correctedQuantity: {
                ...state.pendingDiscrepancy.correctedQuantity,
              },
              reasonCode: state.pendingDiscrepancy.reasonCode,
            },
      lastAppliedVersions: { ...state.lastAppliedVersions },
    };
    await this.tx.donationImpactState.upsert({
      where: { donationId: state.donationId },
      create: { donationId: state.donationId, ...data },
      update: data,
    });
  }

  /** Scope-mandatory aggregation over the caller's organizations (SEC/FR-032). */
  async aggregateForOrganizations(
    scope: RoleScope,
    filter: ReportFilter,
  ): Promise<AggregateTotals> {
    const where = buildWhere(scope, filter, "ANY");
    if (where === "EMPTY_SCOPE") {
      return {
        listedQuantitySum: "0",
        reservedQuantitySum: "0",
        handedOverQuantitySum: "0",
        partnerCollectedQuantitySum: "0",
        deliveredQuantitySum: "0",
        recipientConfirmedQuantitySum: "0",
        verifiedCompletedQuantitySum: "0",
        completedDonationCount: 0,
        unreconciledDonationCount: 0,
      };
    }
    const [sums, completed, unreconciled] = await Promise.all([
      this.tx.donationImpactState.aggregate({
        where,
        _sum: {
          listedQuantity: true,
          reservedQuantity: true,
          handedOverQuantity: true,
          partnerCollectedQuantity: true,
          deliveredQuantity: true,
          recipientConfirmedQuantity: true,
          verifiedCompletedQuantity: true,
        },
      }),
      this.tx.donationImpactState.count({
        where: { AND: [where, { completionOutcome: "COMPLETED" }] },
      }),
      this.tx.donationImpactState.count({
        where: { AND: [where, { completionOutcome: "UNRECONCILED" }] },
      }),
    ]);
    const text = (value: Prisma.Decimal | null): string =>
      value === null ? "0" : value.toString();
    return {
      listedQuantitySum: text(sums._sum.listedQuantity),
      reservedQuantitySum: text(sums._sum.reservedQuantity),
      handedOverQuantitySum: text(sums._sum.handedOverQuantity),
      partnerCollectedQuantitySum: text(sums._sum.partnerCollectedQuantity),
      deliveredQuantitySum: text(sums._sum.deliveredQuantity),
      recipientConfirmedQuantitySum: text(sums._sum.recipientConfirmedQuantity),
      verifiedCompletedQuantitySum: text(sums._sum.verifiedCompletedQuantity),
      completedDonationCount: completed,
      unreconciledDonationCount: unreconciled,
    };
  }
}

function buildWhere(
  scope: RoleScope,
  filter: ReportFilter,
  audience: "DONOR" | "NGO" | "DELIVERY" | "ANY",
): Prisma.DonationImpactStateWhereInput | "EMPTY_SCOPE" {
  const conditions: Prisma.DonationImpactStateWhereInput[] = [];
  const audienceOf = (
    ids: readonly string[],
  ): Prisma.DonationImpactStateWhereInput => {
    const list = { in: [...ids] };
    switch (audience) {
      case "DONOR":
        return { donorOrganizationId: list };
      case "NGO":
        return { ngoOrganizationId: list };
      case "DELIVERY":
        return { deliveryOrganizationId: list };
      case "ANY":
        return {
          OR: [
            { donorOrganizationId: list },
            { ngoOrganizationId: list },
            { deliveryOrganizationId: list },
          ],
        };
    }
  };
  if (!scope.isPlatformAdmin) {
    if (scope.organizationIds.length === 0) return "EMPTY_SCOPE";
    conditions.push(audienceOf(scope.organizationIds));
  } else if (audience !== "ANY") {
    // A platform admin viewing an audience dashboard still sees all rows of
    // that audience; non-null side filter keeps the shape comparable.
    conditions.push(
      audience === "DONOR"
        ? {}
        : audience === "NGO"
          ? { ngoOrganizationId: { not: null } }
          : { deliveryOrganizationId: { not: null } },
    );
  }
  if (filter.organizationId !== undefined) {
    conditions.push(audienceOf([filter.organizationId]));
  }
  if (filter.categoryCode !== undefined) {
    conditions.push({ categoryCode: filter.categoryCode });
  }
  if (filter.fulfillmentMode !== undefined) {
    conditions.push({ fulfillmentMode: filter.fulfillmentMode });
  }
  if (filter.geographyBucket !== undefined) {
    conditions.push(
      filter.geographyBucket === "UNKNOWN"
        ? { localityLabel: null, approxGridCell: null }
        : {
            OR: [
              { localityLabel: filter.geographyBucket },
              { localityLabel: null, approxGridCell: filter.geographyBucket },
            ],
          },
    );
  }
  if (filter.timeRange !== undefined) {
    conditions.push({
      publishedAt: {
        gte: new Date(filter.timeRange.fromUtc),
        lte: new Date(filter.timeRange.toUtc),
      },
    });
  }
  return conditions.length === 0 ? {} : { AND: conditions };
}
