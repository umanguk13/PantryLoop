import type { Prisma } from "./generated/client.ts";
import type { TenantScope } from "../../domain/tenant-scope.ts";
import { ownsDonation, type DonationTx } from "./tenant-guard.ts";

type ProvenanceRow = Prisma.FieldProvenanceGetPayload<object>;

export interface ProvenanceEntry {
  readonly fieldCode: string;
  readonly source: "DONOR_ENTERED" | "DONOR_CONFIRMED_AI_SUGGESTION";
}

export class FieldProvenanceRepository {
  private readonly tx: DonationTx;
  constructor(tx: DonationTx) {
    this.tx = tx;
  }

  /** Sets the source of each field. Returns false (and writes nothing) when the donation is not the caller's. */
  async upsertMany(
    scope: TenantScope,
    donationId: string,
    entries: readonly ProvenanceEntry[],
    now: Date,
  ): Promise<boolean> {
    if (!(await ownsDonation(this.tx, scope, donationId))) return false;
    for (const entry of entries) {
      await this.tx.fieldProvenance.upsert({
        where: {
          donationId_fieldCode: { donationId, fieldCode: entry.fieldCode },
        },
        create: {
          donationId,
          fieldCode: entry.fieldCode,
          source: entry.source,
          updatedAt: now,
        },
        update: { source: entry.source, updatedAt: now },
      });
    }
    return true;
  }

  async list(scope: TenantScope, donationId: string): Promise<ProvenanceRow[]> {
    return this.tx.fieldProvenance.findMany({
      where: {
        donationId,
        donation: { donorOrganizationId: scope.organizationId },
      },
      orderBy: { fieldCode: "asc" },
    });
  }
}
