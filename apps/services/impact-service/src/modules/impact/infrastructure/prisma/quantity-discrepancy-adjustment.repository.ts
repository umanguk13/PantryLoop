// Append-only discrepancy history (task 4.3).
import type { Quantity } from "../../domain/funnel-state.ts";
import type { ImpactTx } from "./client.ts";

export class QuantityDiscrepancyAdjustmentRepository {
  private readonly tx: ImpactTx;

  constructor(tx: ImpactTx) {
    this.tx = tx;
  }

  /** Append-only: history is never updated or deleted (FR-008, FR-009). */
  async append(entry: {
    readonly donationId: string;
    readonly previousQuantity: Quantity;
    readonly newQuantity: Quantity;
    readonly reasonCode: string;
    readonly sourceEventId: string;
  }): Promise<void> {
    await this.tx.quantityDiscrepancyAdjustment.create({
      data: {
        donationId: entry.donationId,
        previousQuantity: entry.previousQuantity.amount,
        previousUnitCode: entry.previousQuantity.unitCode,
        newQuantity: entry.newQuantity.amount,
        newUnitCode: entry.newQuantity.unitCode,
        reasonCode: entry.reasonCode,
        sourceEventId: entry.sourceEventId,
      },
    });
  }

  listByDonation(donationId: string) {
    return this.tx.quantityDiscrepancyAdjustment.findMany({
      where: { donationId },
      orderBy: { appliedAt: "asc" },
    });
  }
}
