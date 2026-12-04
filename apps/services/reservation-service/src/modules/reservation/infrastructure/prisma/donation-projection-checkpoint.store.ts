import type { ReservationTx } from "./client.ts";

/**
 * Last applied donation aggregateVersion per donation (FR-023, FR-081). Display-only state: it never
 * authorizes a reservation status change. Runs on the unit-of-work transaction.
 */
export interface DonationProjectionCheckpointPort {
  /** The stored aggregateVersion for the donation, or null when none is stored. */
  getVersion(donationId: string): Promise<number | null>;
  /** Stores `aggregateVersion`. The caller has already checked it is newer than the stored one. */
  saveVersion(donationId: string, aggregateVersion: number): Promise<void>;
}

export class PrismaDonationProjectionCheckpointStore implements DonationProjectionCheckpointPort {
  private readonly tx: ReservationTx;

  constructor(tx: ReservationTx) {
    this.tx = tx;
  }

  async getVersion(donationId: string): Promise<number | null> {
    const row = await this.tx.donationProjectionCheckpoint.findUnique({
      where: { donationId },
    });
    return row?.aggregateVersion ?? null;
  }

  async saveVersion(
    donationId: string,
    aggregateVersion: number,
  ): Promise<void> {
    await this.tx.donationProjectionCheckpoint.upsert({
      where: { donationId },
      create: { donationId, aggregateVersion },
      update: { aggregateVersion },
    });
  }
}
