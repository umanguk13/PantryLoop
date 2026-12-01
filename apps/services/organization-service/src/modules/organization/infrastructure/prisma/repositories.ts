/**
 * Repository set bound to one transaction. Pass `createRepositories` to the unit of work
 * (`UnitOfWorkFactories.createRepositories`). Idempotency, audit and outbox writers are separate (task 4.3).
 */
import {
  AccountStatusRepository,
  PlatformRoleRepository,
} from "./account-status.repository.ts";
import { CapabilityRepository } from "./capability.repository.ts";
import { ConsentRepository } from "./consent.repository.ts";
import { ContactRepository } from "./contact.repository.ts";
import { InvitationRepository } from "./invitation.repository.ts";
import { LocationRepository } from "./location.repository.ts";
import { MembershipRepository } from "./membership.repository.ts";
import { OrganizationRepository } from "./organization.repository.ts";
import { ServiceAreaRepository } from "./service-area.repository.ts";
import { StatusHistoryRepository } from "./status-history.repository.ts";
import type { PrismaTransaction } from "./unit-of-work.ts";
import { VerificationRepository } from "./verification.repository.ts";

export interface OrganizationRepositories {
  readonly organizations: OrganizationRepository;
  readonly contacts: ContactRepository;
  readonly locations: LocationRepository;
  readonly serviceAreas: ServiceAreaRepository;
  readonly capabilities: CapabilityRepository;
  readonly memberships: MembershipRepository;
  readonly invitations: InvitationRepository;
  readonly verifications: VerificationRepository;
  readonly statusHistory: StatusHistoryRepository;
  readonly consents: ConsentRepository;
  readonly accountStatus: AccountStatusRepository;
  readonly platformRoles: PlatformRoleRepository;
}

export function createRepositories(
  tx: PrismaTransaction,
): OrganizationRepositories {
  const db = tx.client;
  return {
    organizations: new OrganizationRepository(db),
    contacts: new ContactRepository(db),
    locations: new LocationRepository(db),
    serviceAreas: new ServiceAreaRepository(db),
    capabilities: new CapabilityRepository(db),
    memberships: new MembershipRepository(db),
    invitations: new InvitationRepository(db),
    verifications: new VerificationRepository(db),
    statusHistory: new StatusHistoryRepository(db),
    consents: new ConsentRepository(db),
    accountStatus: new AccountStatusRepository(db),
    platformRoles: new PlatformRoleRepository(db),
  };
}
