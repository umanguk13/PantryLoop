import type {
  AuditWriterPort,
  SqlTransaction,
} from "../../infrastructure/prisma/unit-of-work.ts";
import type { DonationProjectionRepository } from "../../infrastructure/prisma/donation-projection.repository.ts";
import type { NgoProjectionRepository } from "../../infrastructure/prisma/ngo-projection.repository.ts";
import type { PolicyVersionRepository } from "../../infrastructure/prisma/policy-version.repository.ts";

/**
 * What the public and internal use cases need from the unit of work. The real `UnitOfWork` of
 * `createMatchingRuntime` satisfies it structurally. Naming only the repository methods the use cases call
 * keeps each use case honest about what it touches. For example, the internal `eligibility/evaluate` use
 * case receives the whole context but reads only `policyVersions` (FR-025, AC-017).
 */
export interface MatchingStoreRepositories {
  readonly donationProjections: Pick<
    DonationProjectionRepository,
    "findById" | "searchMarketplace"
  >;
  readonly ngoProjections: Pick<
    NgoProjectionRepository,
    "findById" | "listVerified"
  >;
  readonly policyVersions: Pick<
    PolicyVersionRepository,
    "create" | "findById" | "findActive" | "list" | "activate"
  >;
}

export interface MatchingStoreContext {
  /** Raw SQL on the unit-of-work transaction. Used only by read models that have no repository. */
  readonly tx: SqlTransaction;
  readonly repositories: MatchingStoreRepositories;
  readonly audit: AuditWriterPort;
}

export interface MatchingStore {
  run<T>(work: (ctx: MatchingStoreContext) => Promise<T>): Promise<T>;
}
