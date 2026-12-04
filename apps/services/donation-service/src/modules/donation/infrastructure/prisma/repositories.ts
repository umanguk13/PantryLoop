import { DonationRepository } from "./donation.repository.ts";
import { DonationLocationRepository } from "./donation-location.repository.ts";
import { DonationImageRepository } from "./donation-image.repository.ts";
import { DonationHoldRepository } from "./donation-hold.repository.ts";
import { DonationHistoryRepository } from "./donation-history.repository.ts";
import { DonorDeclarationRepository } from "./donor-declaration.repository.ts";
import { FieldProvenanceRepository } from "./field-provenance.repository.ts";
import type { DonationTx } from "./tenant-guard.ts";
import type { UnitOfWork } from "./unit-of-work.ts";

/** The unit of work the donation use cases run on: repositories bound to the transaction client. */
export type DonationUnitOfWork = UnitOfWork<DonationRepositories, DonationTx>;

/** The repository set a use case receives from the unit of work (`R` in `UnitOfWork<R, Tx>`). */
export interface DonationRepositories {
  readonly donations: DonationRepository;
  readonly locations: DonationLocationRepository;
  readonly images: DonationImageRepository;
  readonly holds: DonationHoldRepository;
  readonly history: DonationHistoryRepository;
  readonly declarations: DonorDeclarationRepository;
  readonly provenance: FieldProvenanceRepository;
}

/** Binds every repository to one transaction client. Pass this as `UnitOfWorkFactories.repositories`. */
export function createRepositories(tx: DonationTx): DonationRepositories {
  return {
    donations: new DonationRepository(tx),
    locations: new DonationLocationRepository(tx),
    images: new DonationImageRepository(tx),
    holds: new DonationHoldRepository(tx),
    history: new DonationHistoryRepository(tx),
    declarations: new DonorDeclarationRepository(tx),
    provenance: new FieldProvenanceRepository(tx),
  };
}
