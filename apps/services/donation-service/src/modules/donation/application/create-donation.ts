import { badRequest } from "@pantryloop/backend-common";
import { validateAllergenDeclaration } from "../domain/allergen-rules.ts";
import { validateDates } from "../domain/date-rules.ts";
import { validateQuantity } from "../domain/quantity-rules.ts";
import type { TenantScope } from "../domain/tenant-scope.ts";
import { IdempotencyStore } from "../infrastructure/idempotency/idempotency-store.ts";
import type { DonationDraftInput } from "../infrastructure/prisma/donation.repository.ts";
import type { DonationUnitOfWork } from "../infrastructure/prisma/repositories.ts";
import type { DonationPolicyConfig } from "../infrastructure/policy/policy-config.ts";
import {
  idempotencyKeyRequired,
  organizationNotVerified,
  organizationSuspended,
  organizationTypeNotAllowed,
} from "../presentation/errors.ts";
import { toDonationRepresentation } from "./donation-representation.ts";

/**
 * Create a Donation draft (FR-001 to FR-009, API-003). One transaction writes the Donation (DRAFT, AVAILABLE,
 * version 1), its status history row, the audit event and the idempotency record. No donation event is
 * emitted. The audit writer's own `AuditEventRecorded` outbox row (FR-123) is the only outbox write.
 */

export interface CreateDonationInput {
  readonly foodName: string;
  readonly description?: string | undefined;
  readonly categoryCode?: string | undefined;
  readonly foodConditionCode?: string | undefined;
  readonly allergenMode?: "LISTED" | "NONE_DECLARED" | "UNKNOWN" | undefined;
  readonly allergenCodes?: readonly string[] | undefined;
  readonly storageCodes?: readonly string[] | undefined;
  readonly handlingCodes?: readonly string[] | undefined;
  readonly preparedAt?: Date | undefined;
  readonly useByAt?: Date | undefined;
  readonly collectionWindowStartAt?: Date | undefined;
  readonly collectionDeadlineAt?: Date | undefined;
  readonly quantity?: number | undefined;
  readonly unitCode?: string | undefined;
}

export interface CreateDonationActor {
  readonly scope: TenantScope;
  /** Membership role from the live check. Anything but a donor role means the organization is not a donor. */
  readonly role: string;
  readonly organizationStatus: string;
}

export interface CreateDonationCommand {
  readonly actor: CreateDonationActor;
  readonly idempotencyKey: string | undefined;
  readonly input: CreateDonationInput;
  readonly correlationId?: string;
}

export interface CreateDonationDeps {
  readonly uow: DonationUnitOfWork;
  readonly policy: DonationPolicyConfig;
  readonly now?: () => Date;
}

export interface CreateDonationResult {
  readonly status: number;
  readonly body: unknown;
  readonly replayed: boolean;
}

const DONOR_ROLES: readonly string[] = ["DONOR_ADMIN", "DONOR_STAFF"];
const MAX_IDEMPOTENCY_KEY_LENGTH = 128;
const KEY_PATTERN = /^[\x21-\x7e]+$/;

/** FR-002. A missing or blank key is IDEMPOTENCY_KEY_REQUIRED, a malformed one is VALIDATION_FAILED. */
export function requireIdempotencyKey(raw: string | undefined): string {
  const key = raw?.trim() ?? "";
  if (key.length === 0) throw idempotencyKeyRequired();
  if (key.length > MAX_IDEMPOTENCY_KEY_LENGTH || !KEY_PATTERN.test(key)) {
    throw badRequest("The Idempotency-Key header is invalid.");
  }
  return key;
}

/** FR-005, FR-006, FR-007. PENDING organizations may draft (assumption A-03). */
export function assertMayDraft(actor: CreateDonationActor): void {
  if (!DONOR_ROLES.includes(actor.role)) throw organizationTypeNotAllowed();
  if (actor.organizationStatus === "SUSPENDED") throw organizationSuspended();
  if (actor.organizationStatus === "REJECTED") throw organizationNotVerified();
  if (
    actor.organizationStatus !== "VERIFIED" &&
    actor.organizationStatus !== "PENDING"
  ) {
    throw organizationNotVerified();
  }
}

export interface FieldIssue {
  readonly field: string;
  readonly code: string;
}

function outsideCatalog(
  field: string,
  values: readonly string[],
  catalog: ReadonlySet<string> | undefined,
): FieldIssue[] {
  if (catalog === undefined) return [];
  return values.some((value) => !catalog.has(value))
    ? [{ field, code: "NOT_IN_CATALOG" }]
    : [];
}

/** Field-level checks that need the clock or the configured catalogs (FR-023 to FR-030). */
export function collectIssues(
  input: CreateDonationInput,
  policy: DonationPolicyConfig,
  now: Date,
): FieldIssue[] {
  const issues: FieldIssue[] = [];

  const dates = validateDates({
    preparedAt: input.preparedAt ?? null,
    useByAt: input.useByAt ?? null,
    collectionWindowStartAt: input.collectionWindowStartAt ?? null,
    collectionDeadlineAt: input.collectionDeadlineAt ?? null,
    now,
  });
  if (!dates.ok) issues.push(...dates.issues);

  if (input.quantity !== undefined || input.unitCode !== undefined) {
    const quantity = validateQuantity({
      quantity: input.quantity,
      unitCode: input.unitCode,
    });
    if (!quantity.ok) issues.push(...quantity.issues);
  }

  if (input.allergenMode !== undefined || input.allergenCodes !== undefined) {
    const allergens = validateAllergenDeclaration({
      mode: input.allergenMode,
      codes: input.allergenCodes ?? [],
    });
    if (!allergens.ok) issues.push(...allergens.issues);
  }

  if (input.foodConditionCode !== undefined) {
    issues.push(
      ...outsideCatalog(
        "foodConditionCode",
        [input.foodConditionCode],
        policy.foodConditionCatalog,
      ),
    );
  }
  issues.push(
    ...outsideCatalog(
      "allergenCodes",
      input.allergenCodes ?? [],
      policy.allergenCatalog,
    ),
    ...outsideCatalog(
      "storageCodes",
      input.storageCodes ?? [],
      policy.storageCatalog,
    ),
    ...outsideCatalog(
      "handlingCodes",
      input.handlingCodes ?? [],
      policy.handlingCatalog,
    ),
  );
  return issues;
}

function toDraftInput(
  input: CreateDonationInput,
  now: Date,
): DonationDraftInput {
  return {
    foodName: input.foodName,
    updatedAt: now,
    ...(input.description !== undefined && { description: input.description }),
    ...(input.categoryCode !== undefined && {
      categoryCode: input.categoryCode,
    }),
    ...(input.foodConditionCode !== undefined && {
      foodConditionCode: input.foodConditionCode,
    }),
    ...(input.allergenMode !== undefined && {
      allergenMode: input.allergenMode,
    }),
    ...(input.allergenCodes !== undefined && {
      allergenCodes: [...input.allergenCodes],
    }),
    ...(input.storageCodes !== undefined && {
      storageCodes: [...input.storageCodes],
    }),
    ...(input.handlingCodes !== undefined && {
      handlingCodes: [...input.handlingCodes],
    }),
    ...(input.preparedAt !== undefined && { preparedAt: input.preparedAt }),
    ...(input.useByAt !== undefined && { useByAt: input.useByAt }),
    ...(input.collectionWindowStartAt !== undefined && {
      collectionWindowStartAt: input.collectionWindowStartAt,
    }),
    ...(input.collectionDeadlineAt !== undefined && {
      collectionDeadlineAt: input.collectionDeadlineAt,
    }),
    // Only the current quantity is set. The original quantity is fixed at first publication (FR-024).
    ...(input.quantity !== undefined &&
      input.unitCode !== undefined && {
        currentQuantity: input.quantity.toString(),
        currentUnitCode: input.unitCode,
      }),
  };
}

export async function createDonation(
  deps: CreateDonationDeps,
  command: CreateDonationCommand,
): Promise<CreateDonationResult> {
  const { actor, input } = command;
  const key = requireIdempotencyKey(command.idempotencyKey);
  assertMayDraft(actor);

  const now = (deps.now ?? (() => new Date()))();
  const issues = collectIssues(input, deps.policy, now);
  if (issues.length > 0) {
    throw badRequest("The request is invalid.", { issues });
  }

  const identity = {
    donorOrganizationId: actor.scope.organizationId,
    userId: actor.scope.userId,
    key,
  };

  return deps.uow.run(async ({ tx, repositories, audit }) => {
    const { response, replayed } = await new IdempotencyStore(tx).execute(
      identity,
      input,
      async () => {
        const donation = await repositories.donations.createDraft(
          actor.scope,
          toDraftInput(input, now),
        );
        await repositories.history.appendStatusChange(
          actor.scope,
          donation.id,
          {
            fromListingStatus: null,
            toListingStatus: donation.listingStatus,
            fromAvailabilityStatus: null,
            toAvailabilityStatus: donation.availabilityStatus,
            reasonCode: "CREATED",
          },
        );
        await audit.record({
          actor: actor.scope.userId,
          action: "DONATION_CREATED",
          resource: `donation:${donation.id}`,
          outcome: "SUCCESS",
          ...(command.correlationId !== undefined && {
            correlationId: command.correlationId,
          }),
          metadata: {
            donationId: donation.id,
            donorOrganizationId: actor.scope.organizationId,
            aggregateVersion: donation.aggregateVersion,
          },
        });
        return { status: 201, body: toDonationRepresentation(donation) };
      },
    );
    return { status: response.status, body: response.body, replayed };
  });
}
