import type { MatchingTx } from "./client.ts";
import { DonationProjectionRepository } from "./donation-projection.repository.ts";
import { NgoProjectionRepository } from "./ngo-projection.repository.ts";
import { PolicyVersionRepository } from "./policy-version.repository.ts";
import type { UnitOfWork } from "./unit-of-work.ts";

/** The unit of work the matching use cases run on: repositories bound to the transaction client. */
export type MatchingUnitOfWork = UnitOfWork<MatchingRepositories, MatchingTx>;

/** The repository set a use case receives from the unit of work (`R` in `UnitOfWork<R, Tx>`). */
export interface MatchingRepositories {
  readonly donationProjections: DonationProjectionRepository;
  readonly ngoProjections: NgoProjectionRepository;
  readonly policyVersions: PolicyVersionRepository;
}

/** Binds every repository to one transaction client. Pass this as `UnitOfWorkFactories.repositories`. */
export function createRepositories(tx: MatchingTx): MatchingRepositories {
  return {
    donationProjections: new DonationProjectionRepository(tx),
    ngoProjections: new NgoProjectionRepository(tx),
    policyVersions: new PolicyVersionRepository(tx),
  };
}
