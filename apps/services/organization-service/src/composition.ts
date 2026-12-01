/**
 * Composition root of organization-service (PL-003 task 14.1).
 *
 * Builds the real dependencies (Prisma client with the runtime role, unit of work, repositories,
 * audit and outbox writers, auth provider, service identity verifier, storage port, image sanitizer
 * and policy) and the Express routers that use them. Technical settings may be unset: the service
 * still boots and each dependency fails closed at the point of use (503), never a guessed value.
 *
 * The internal router includes the ADR-0002 private-location read (task 13.2, ADR-0002 Accepted).
 */
import {
  AppError,
  AuthProviderUnavailableError,
  JwksAuthProvider,
  JwtServiceIdentityVerifier,
  ServiceIdentityError,
} from "@pantryloop/backend-common";
import type {
  AuthProvider,
  Logger,
  ServiceIdentityVerifier,
} from "@pantryloop/backend-common";
import type { Router } from "express";
import type { ServiceConfig } from "./config/config.ts";
import { createAuditHistory } from "./modules/organization/application/audit-history.ts";
import type { AuditReadDb } from "./modules/organization/application/audit-history.ts";
import { createManageAccounts } from "./modules/organization/application/manage-accounts.ts";
import { createManageCapabilities } from "./modules/organization/application/manage-capabilities.ts";
import { createManageContacts } from "./modules/organization/application/manage-contacts.ts";
import { createManageInvitations } from "./modules/organization/application/manage-invitations.ts";
import { createManageLocations } from "./modules/organization/application/manage-locations.ts";
import { createManageMembers } from "./modules/organization/application/manage-members.ts";
import { createManageOrganizationStatus } from "./modules/organization/application/manage-organization-status.ts";
import { createManageServiceAreas } from "./modules/organization/application/manage-service-areas.ts";
import { createManageStorefrontDesignation } from "./modules/organization/application/manage-storefront-designation.ts";
import { createPrivateLocationRead } from "./modules/organization/application/private-location-read.ts";
import { createReadModels } from "./modules/organization/application/read-models.ts";
import { createReadOrganization } from "./modules/organization/application/read-organization.ts";
import { createRegisterOrganization } from "./modules/organization/application/register-organization.ts";
import { createUpdateProfile } from "./modules/organization/application/update-profile.ts";
import { createVerificationDocumentAccess } from "./modules/organization/application/verification-document-access.ts";
import { createVerificationReviewContacts } from "./modules/organization/application/verification-review-contacts.ts";
import { createVerificationWorkflow } from "./modules/organization/application/verification-workflow.ts";
import { createAuditWriter } from "./modules/organization/infrastructure/audit/audit-writer.ts";
import { createOutboxWriter } from "./modules/organization/infrastructure/outbox/outbox-writer.ts";
import { createWellFormedCapabilityCatalog } from "./modules/organization/infrastructure/policy/capability-catalog.ts";
import { createOrganizationPolicyConfig } from "./modules/organization/infrastructure/policy/policy-config.ts";
import { createPrismaClient } from "./modules/organization/infrastructure/prisma/client.ts";
import type { PrismaClient } from "./modules/organization/infrastructure/prisma/client.ts";
import { createRepositories } from "./modules/organization/infrastructure/prisma/repositories.ts";
import type { OrganizationRepositories } from "./modules/organization/infrastructure/prisma/repositories.ts";
import { createPrismaTenantMembershipLookup } from "./modules/organization/infrastructure/prisma/tenant-membership-lookup.ts";
import {
  UnitOfWorkUnavailableError,
  createUnitOfWork,
} from "./modules/organization/infrastructure/prisma/unit-of-work.ts";
import type { OrganizationUnitOfWork } from "./modules/organization/infrastructure/prisma/unit-of-work.ts";
import type { DocumentStoragePort } from "./modules/organization/infrastructure/storage/document-storage.ts";
import { HttpSupabaseStorage } from "./modules/organization/infrastructure/storage/http-supabase-storage.ts";
import { SharpImageSanitizer } from "./modules/organization/infrastructure/storage/image-sanitizer.ts";
import type { ImageSanitizerPort } from "./modules/organization/infrastructure/storage/image-sanitizer.ts";
import { UnavailableDocumentStorage } from "./modules/organization/infrastructure/storage/unavailable-storage.ts";
import { createDenialAuditRecorder } from "./modules/organization/presentation/middleware/denial-audit.ts";
import type { TenantMembershipLookup } from "./modules/organization/presentation/middleware/tenant-scope.middleware.ts";
import { createAccountsRouter } from "./modules/organization/presentation/routes/accounts.router.ts";
import { createAuditRouter } from "./modules/organization/presentation/routes/audit.router.ts";
import { createCapabilitiesRouter } from "./modules/organization/presentation/routes/capabilities.router.ts";
import { createContactsRouter } from "./modules/organization/presentation/routes/contacts.router.ts";
import { createInternalRouter } from "./modules/organization/presentation/routes/internal.router.ts";
import { createInvitationsRouter } from "./modules/organization/presentation/routes/invitations.router.ts";
import { createLocationsRouter } from "./modules/organization/presentation/routes/locations.router.ts";
import { createMembersRouter } from "./modules/organization/presentation/routes/members.router.ts";
import { createOrganizationsRouter } from "./modules/organization/presentation/routes/organizations.router.ts";
import { createServiceAreasRouter } from "./modules/organization/presentation/routes/service-areas.router.ts";
import { createStatusRouter } from "./modules/organization/presentation/routes/status.router.ts";
import { createVerificationRouter } from "./modules/organization/presentation/routes/verification.router.ts";

/** Replaceable pieces, so tests can run the real wiring with a test token provider. */
export interface CompositionOverrides {
  readonly authProvider?: AuthProvider;
  readonly serviceIdentityVerifier?: ServiceIdentityVerifier;
  readonly storage?: DocumentStoragePort;
  readonly sanitizer?: ImageSanitizerPort;
  /** Defaults to the client built from ORGANIZATION_DATABASE_URL. */
  readonly prisma?: PrismaClient;
}

export interface OrganizationComposition {
  /** Public routers first, the internal router last. Mount in this order. */
  readonly routers: readonly Router[];
  /** True when a database client exists (ORGANIZATION_DATABASE_URL was set). */
  readonly databaseConfigured: boolean;
  /** Releases the database pool. Safe to call more than once. */
  close(): Promise<void>;
}

/** Fails closed: every verification reports the provider as unavailable (503). */
const unconfiguredAuthProvider: AuthProvider = {
  verifyAccessToken: () => Promise.reject(new AuthProviderUnavailableError()),
};

export function buildAuthProvider(config: ServiceConfig): AuthProvider {
  if (
    config.SUPABASE_JWKS_URL === undefined ||
    config.SUPABASE_JWT_ISSUER === undefined ||
    config.SUPABASE_JWT_AUDIENCE === undefined ||
    config.JWT_ALGORITHMS_ALLOWED === undefined ||
    config.JWKS_CACHE_TTL_SECONDS === undefined
  ) {
    return unconfiguredAuthProvider;
  }
  return new JwksAuthProvider({
    jwksUrl: config.SUPABASE_JWKS_URL,
    issuer: config.SUPABASE_JWT_ISSUER,
    audience: config.SUPABASE_JWT_AUDIENCE,
    algorithms: config.JWT_ALGORITHMS_ALLOWED,
    clockSkewSeconds: config.JWT_CLOCK_SKEW_SECONDS ?? 0,
    cacheTtlSeconds: config.JWKS_CACHE_TTL_SECONDS,
    nodeEnv: config.NODE_ENV,
    ...(config.JWKS_REFRESH_MIN_INTERVAL_SECONDS !== undefined && {
      minRefreshIntervalSeconds: config.JWKS_REFRESH_MIN_INTERVAL_SECONDS,
    }),
    ...(config.JWKS_FETCH_TIMEOUT_MS !== undefined && {
      fetchTimeoutMs: config.JWKS_FETCH_TIMEOUT_MS,
    }),
  });
}

/** Fails closed: no known caller keys, so every service token is rejected ("unknown", 401). */
const unconfiguredServiceVerifier: ServiceIdentityVerifier = {
  verify: () => Promise.reject(new ServiceIdentityError("unknown")),
};

export function buildServiceIdentityVerifier(
  config: ServiceConfig,
): ServiceIdentityVerifier {
  const keys = config.SERVICE_IDENTITY_PUBLIC_KEYS;
  return keys === undefined
    ? unconfiguredServiceVerifier
    : new JwtServiceIdentityVerifier({ publicKeys: keys });
}

export function buildStorage(config: ServiceConfig): DocumentStoragePort {
  return config.SUPABASE_URL !== undefined &&
    config.SUPABASE_SERVICE_ROLE_KEY !== undefined
    ? new HttpSupabaseStorage({
        supabaseUrl: config.SUPABASE_URL,
        serviceRoleKey: config.SUPABASE_SERVICE_ROLE_KEY,
      })
    : new UnavailableDocumentStorage();
}

/** Unit of work used when no database is configured: every call is a 503, nothing is guessed. */
const unavailableUnitOfWork: OrganizationUnitOfWork<OrganizationRepositories> =
  {
    run: () => Promise.reject(new UnitOfWorkUnavailableError(0)),
    asCommonUnitOfWork: () => ({
      run: () => Promise.reject(new UnitOfWorkUnavailableError(0)),
    }),
  };

const unavailableMemberships: TenantMembershipLookup = {
  findActiveMembership: () => Promise.reject(new UnitOfWorkUnavailableError(0)),
};

/** The audit read surface with no database: the router maps this to 503. */
const unavailableAuditDb = {
  auditEvent: {
    findMany: () => Promise.reject(new UnitOfWorkUnavailableError(0)),
  },
} as unknown as AuditReadDb; // Only `findMany` is used by the history read.

/**
 * Turns a database failure that is not a service error (connection refused, pool timeout) into the
 * unavailable error, so the routers answer 503 instead of leaking an internal error (SEC-009).
 */
function failClosed<T>(work: () => Promise<T>): Promise<T> {
  return work().catch((error: unknown) => {
    if (error instanceof AppError) throw error;
    throw new AppError(
      503,
      "UPSTREAM_UNAVAILABLE",
      "The service is temporarily unavailable. Retry the request.",
    );
  });
}

export function buildOrganizationComposition(
  config: ServiceConfig,
  logger: Logger,
  overrides: CompositionOverrides = {},
): OrganizationComposition {
  const prisma =
    overrides.prisma ??
    (config.ORGANIZATION_DATABASE_URL === undefined
      ? undefined
      : createPrismaClient({ databaseUrl: config.ORGANIZATION_DATABASE_URL }));
  const uow: OrganizationUnitOfWork<OrganizationRepositories> =
    prisma === undefined
      ? unavailableUnitOfWork
      : createUnitOfWork(prisma, {
          createRepositories,
          createAuditWriter: (tx, outbox) => createAuditWriter(tx, outbox),
          createOutboxWriter: (tx) => createOutboxWriter(tx),
        });
  const tenantLookup =
    prisma === undefined
      ? unavailableMemberships
      : createPrismaTenantMembershipLookup(prisma);
  const memberships: TenantMembershipLookup = {
    findActiveMembership: (organizationId, userId) =>
      failClosed(() =>
        tenantLookup.findActiveMembership(organizationId, userId),
      ),
  };

  const policyConfig = createOrganizationPolicyConfig(config);
  const policy = (): typeof policyConfig => policyConfig;
  const storage = overrides.storage ?? buildStorage(config);
  const sanitizer = overrides.sanitizer ?? new SharpImageSanitizer();

  const auth = {
    authProvider: overrides.authProvider ?? buildAuthProvider(config),
    accounts: {
      findForInternal: (userId: string) =>
        failClosed(() =>
          uow.run(({ repositories }) =>
            repositories.accountStatus.findForInternal(userId),
          ),
        ),
    },
  };
  const platformRoles = {
    isPlatformAdminForInternal: (userId: string) =>
      failClosed(() =>
        uow.run(({ repositories }) =>
          repositories.platformRoles.isPlatformAdminForInternal(userId),
        ),
      ),
  };
  const denialAudit = createDenialAuditRecorder(uow);

  const verification = createVerificationWorkflow({
    uow,
    storage,
    sanitizer,
    policy,
    onStorageCleanupFailure: () => {
      // The key is not logged: it identifies a private document. Only the event is recorded.
      logger.warn("Verification document cleanup failed");
    },
  });

  const routers: Router[] = [
    createOrganizationsRouter({
      auth,
      registerOrganization: createRegisterOrganization({ uow }),
      readOrganization: createReadOrganization({ uow }),
      updateProfile: createUpdateProfile({ uow }),
      tenant: { denialAudit, memberships },
    }),
    createAccountsRouter({
      auth,
      platformRoles,
      denialAudit,
      manageAccounts: createManageAccounts({ uow }),
    }),
    createInvitationsRouter({
      auth,
      memberships,
      denialAudit,
      manageInvitations: createManageInvitations({
        uow,
        policy: policyConfig,
        hashSecret: config.INVITATION_CODE_HASH_SECRET,
      }),
    }),
    createMembersRouter({
      auth,
      memberships,
      denialAudit,
      manageMembers: createManageMembers({ uow }),
    }),
    createContactsRouter({
      auth,
      memberships,
      denialAudit,
      manageContacts: createManageContacts({ uow }),
    }),
    createLocationsRouter({
      auth,
      memberships,
      denialAudit,
      manageLocations: createManageLocations({ uow, policy }),
      manageStorefront: createManageStorefrontDesignation({ uow, policy }),
    }),
    createServiceAreasRouter({
      auth,
      memberships,
      denialAudit,
      manageServiceAreas: createManageServiceAreas({ uow, policy }),
    }),
    createCapabilitiesRouter({
      auth,
      memberships,
      denialAudit,
      manageCapabilities: createManageCapabilities({
        uow,
        catalog: createWellFormedCapabilityCatalog(),
      }),
    }),
    createVerificationRouter({
      auth,
      memberships,
      denialAudit,
      verification,
      platformRoles,
      documentAccess: createVerificationDocumentAccess({
        uow,
        storage,
        policy,
      }),
      reviewContacts: createVerificationReviewContacts({ uow }),
    }),
    createStatusRouter({
      auth,
      platformRoles,
      memberships,
      denialAudit,
      manageStatus: createManageOrganizationStatus({ uow }),
    }),
    createAuditRouter({
      auth,
      platformRoles,
      memberships,
      denialAudit,
      auditHistory: createAuditHistory({
        db: prisma ?? unavailableAuditDb,
        defaultLimit: config.ORG_LIST_DEFAULT_LIMIT,
        maxLimit: config.ORG_LIST_MAX_LIMIT,
      }),
    }),
    // Internal router last: it only matches /internal/v1 and the gateway never routes there.
    createInternalRouter({
      verifier:
        overrides.serviceIdentityVerifier ??
        buildServiceIdentityVerifier(config),
      readModels: createReadModels({ uow }),
      privateLocation: createPrivateLocationRead({ uow }),
    }),
  ];

  let closed = false;
  return {
    routers,
    databaseConfigured: prisma !== undefined,
    async close() {
      if (closed || prisma === undefined) return;
      closed = true;
      // A client passed in by a test belongs to the test.
      if (overrides.prisma === undefined) await prisma.$disconnect();
    },
  };
}
