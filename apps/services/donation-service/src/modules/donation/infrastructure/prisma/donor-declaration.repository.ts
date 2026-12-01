import type { Prisma } from "./generated/client.ts";
import type { TenantScope } from "../../domain/tenant-scope.ts";
import { ownsDonation, type DonationTx } from "./tenant-guard.ts";

type DeclarationRow = Prisma.DonorDeclarationGetPayload<object>;

/** Donor confirmations (PRV-003). Append and read only. */
export class DonorDeclarationRepository {
  private readonly tx: DonationTx;
  constructor(tx: DonationTx) {
    this.tx = tx;
  }

  /** Returns null when the donation is not the caller's. */
  async record(
    scope: TenantScope,
    donationId: string,
    declarationPolicyVersion: string,
    donationVersion: number,
  ): Promise<DeclarationRow | null> {
    if (!(await ownsDonation(this.tx, scope, donationId))) return null;
    return this.tx.donorDeclaration.create({
      data: {
        donationId,
        userId: scope.userId,
        declarationPolicyVersion,
        donationVersion,
      },
    });
  }

  async findLatest(
    scope: TenantScope,
    donationId: string,
  ): Promise<DeclarationRow | null> {
    return this.tx.donorDeclaration.findFirst({
      where: {
        donationId,
        donation: { donorOrganizationId: scope.organizationId },
      },
      orderBy: [{ donationVersion: "desc" }, { occurredAt: "desc" }],
    });
  }
}
