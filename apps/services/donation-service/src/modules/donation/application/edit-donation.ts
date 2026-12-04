import {
  badRequest,
  generateCorrelationId,
  notFound,
} from "@pantryloop/backend-common";
import type { AppError } from "@pantryloop/backend-common";
import { canEditContentFields } from "../domain/edit-lock.ts";
import { evaluateReservable } from "../domain/hold.ts";
import type { HoldKind } from "../domain/hold.ts";
import { checkPublicationCompleteness } from "../domain/publication-completeness.ts";
import type { TenantScope } from "../domain/tenant-scope.ts";
import { buildDonationUpdated } from "../../../messaging/events.ts";
import type { DonationPatch } from "../infrastructure/prisma/donation.repository.ts";
import type { Prisma } from "../infrastructure/prisma/generated/client.ts";
import type { ProvenanceEntry } from "../infrastructure/prisma/field-provenance.repository.ts";
import type { DonationUnitOfWork } from "../infrastructure/prisma/repositories.ts";
import type { DonationPolicyConfig } from "../infrastructure/policy/policy-config.ts";
import {
  donationIncomplete,
  donationNotEditable,
  editLockedByReservation,
  policyNotConfigured,
  versionConflict,
} from "../presentation/errors.ts";
import {
  assertMayDraft,
  collectIssues,
  type CreateDonationActor,
  type CreateDonationInput,
} from "./create-donation.ts";
import { toDonationRepresentation } from "./donation-representation.ts";
import { appendQuantityChangedIfAny } from "./quantity-history.ts";

/**
 * Edit a Donation (FR-010 to FR-017, FR-031, PRV-003). One transaction holds the row lock, checks the
 * Edit_Lock and the version, applies the change and writes revision, quantity history, provenance, the
 * Donor_Declaration (PUBLISHED only), the audit event and the `DonationUpdated` outbox row (PUBLISHED only).
 * A request that changes nothing writes nothing.
 */

type DonationRow = Prisma.DonationGetPayload<object>;

/** Content_Fields a donor may submit in an edit. Every key is optional. */
export type EditDonationFields = {
  readonly [K in keyof CreateDonationInput]?:
    CreateDonationInput[K] | undefined;
};

export const EDITABLE_FIELD_CODES = [
  "foodName",
  "description",
  "categoryCode",
  "foodConditionCode",
  "allergenMode",
  "allergenCodes",
  "storageCodes",
  "handlingCodes",
  "preparedAt",
  "useByAt",
  "collectionWindowStartAt",
  "collectionDeadlineAt",
  "quantity",
  "unitCode",
] as const;

export type EditableFieldCode = (typeof EDITABLE_FIELD_CODES)[number];

export interface EditDonationInput {
  readonly expectedVersion: number;
  readonly fields: EditDonationFields;
  /** Declaration policy version the donor confirmed. Required to edit a PUBLISHED donation (FR-015). */
  readonly declarationPolicyVersion?: string | undefined;
  /** Fields whose submitted value the donor accepted from an AI suggestion (FR-012). */
  readonly aiSuggestedFieldCodes?: readonly EditableFieldCode[] | undefined;
}

export interface EditDonationCommand {
  readonly actor: CreateDonationActor;
  readonly donationId: string;
  readonly input: EditDonationInput;
  readonly correlationId?: string;
}

export interface EditDonationDeps {
  readonly uow: DonationUnitOfWork;
  readonly policy: DonationPolicyConfig;
  readonly now?: () => Date;
}

export interface EditDonationResult {
  readonly status: 200;
  readonly body: unknown;
  /** False when the request changed nothing (FR-017). */
  readonly changed: boolean;
}

type Outcome =
  | { readonly kind: "done"; readonly result: EditDonationResult }
  | { readonly kind: "rejected"; readonly error: AppError };

const SCALAR_FIELDS = [
  "foodName",
  "description",
  "categoryCode",
  "foodConditionCode",
  "allergenMode",
] as const;
const SET_FIELDS = ["allergenCodes", "storageCodes", "handlingCodes"] as const;
const DATE_FIELDS = [
  "preparedAt",
  "useByAt",
  "collectionWindowStartAt",
  "collectionDeadlineAt",
] as const;

const sameSet = (a: readonly string[], b: readonly string[]): boolean => {
  const set = new Set(b);
  return a.length === b.length && a.every((value) => set.has(value));
};

const sameDate = (a: Date | null, b: Date): boolean =>
  a !== null && a.getTime() === b.getTime();

interface Plan {
  readonly patch: DonationPatch;
  readonly changed: EditableFieldCode[];
  /** Values to validate: each rule group is complete (merged with stored values) when any member is submitted. */
  readonly toValidate: CreateDonationInput;
  /** The quantity after the edit, or null when the donation has none. */
  readonly nextQuantity: { quantity: number; unitCode: string } | null;
}

/** Merge the submitted fields over the stored row, and list what actually changes. */
function planEdit(row: DonationRow, fields: EditDonationFields): Plan {
  const patch: Record<string, unknown> = {};
  const changed: EditableFieldCode[] = [];
  const validate: Record<string, unknown> = { foodName: row.foodName };

  for (const key of SCALAR_FIELDS) {
    const value = fields[key];
    if (value === undefined) continue;
    if (key !== "allergenMode") validate[key] = value;
    if (value !== row[key]) {
      patch[key] = value;
      changed.push(key);
    }
  }

  // Allergen group: a mode other than LISTED clears the stored codes unless the request says otherwise.
  const mode = fields.allergenMode ?? row.allergenMode ?? undefined;
  const allergenCodes =
    fields.allergenCodes ??
    (fields.allergenMode !== undefined && fields.allergenMode !== "LISTED"
      ? []
      : row.allergenCodes);
  if (fields.allergenMode !== undefined || fields.allergenCodes !== undefined) {
    validate["allergenMode"] = mode;
    validate["allergenCodes"] = allergenCodes;
    if (!sameSet(allergenCodes, row.allergenCodes)) {
      patch["allergenCodes"] = [...allergenCodes];
      changed.push("allergenCodes");
    }
  }
  for (const key of SET_FIELDS) {
    if (key === "allergenCodes") continue;
    const value = fields[key];
    if (value === undefined) continue;
    validate[key] = value;
    if (!sameSet(value, row[key])) {
      patch[key] = [...value];
      changed.push(key);
    }
  }

  const datesTouched = DATE_FIELDS.some((key) => fields[key] !== undefined);
  for (const key of DATE_FIELDS) {
    const value = fields[key];
    if (datesTouched) validate[key] = value ?? row[key] ?? undefined;
    if (value !== undefined && !sameDate(row[key], value)) {
      patch[key] = value;
      changed.push(key);
    }
  }

  const storedQuantity =
    row.currentQuantity === null ? undefined : Number(row.currentQuantity);
  const quantity = fields.quantity ?? storedQuantity;
  const unitCode = fields.unitCode ?? row.currentUnitCode ?? undefined;
  if (fields.quantity !== undefined || fields.unitCode !== undefined) {
    validate["quantity"] = quantity;
    validate["unitCode"] = unitCode;
    const quantityChanged =
      fields.quantity !== undefined && fields.quantity !== storedQuantity;
    const unitChanged =
      fields.unitCode !== undefined && fields.unitCode !== row.currentUnitCode;
    if (quantityChanged) changed.push("quantity");
    if (unitChanged) changed.push("unitCode");
    // Both columns are written together. Validation has already ensured both values exist.
    if (
      (quantityChanged || unitChanged) &&
      quantity !== undefined &&
      unitCode !== undefined
    ) {
      patch["currentQuantity"] = quantity.toString();
      patch["currentUnitCode"] = unitCode;
    }
  }

  return {
    patch: patch as DonationPatch,
    changed,
    toValidate: validate as unknown as CreateDonationInput,
    nextQuantity:
      quantity !== undefined && unitCode !== undefined
        ? { quantity, unitCode }
        : null,
  };
}

/** Provenance per changed field. A donor value always replaces a suggestion (FR-012, FR-031). */
function provenanceFor(
  changed: readonly EditableFieldCode[],
  accepted: readonly EditableFieldCode[],
): ProvenanceEntry[] {
  return changed.map((fieldCode) => ({
    fieldCode,
    source: accepted.includes(fieldCode)
      ? "DONOR_CONFIRMED_AI_SUGGESTION"
      : "DONOR_ENTERED",
  }));
}

export async function editDonation(
  deps: EditDonationDeps,
  command: EditDonationCommand,
): Promise<EditDonationResult> {
  const { actor, input, donationId } = command;
  assertMayDraft(actor);
  const now = (deps.now ?? (() => new Date()))();
  const scope: TenantScope = actor.scope;
  const correlation =
    command.correlationId === undefined
      ? {}
      : { correlationId: command.correlationId };

  const outcome = await deps.uow.run(
    async ({ repositories, audit, outbox, lockDonation }): Promise<Outcome> => {
      const deny = async (
        reasonCode: string,
        error: AppError,
      ): Promise<Outcome> => {
        // The denial is audited and committed, then thrown by the caller. Throwing here would roll it back.
        await audit.record({
          actor: scope.userId,
          action: "ACCESS_DENIED",
          resource: `donation:${donationId}`,
          outcome: "DENIED",
          ...correlation,
          metadata: { resourceType: "donation", reasonCode },
        });
        return { kind: "rejected", error };
      };

      // Row lock first (NFR-011): a concurrent writer waits here, then sees the committed version.
      await lockDonation(donationId);
      const row = await repositories.donations.findById(scope, donationId);
      if (row === null) return deny("NOT_FOUND", notFound());

      // FR-013, FR-014: the lock applies whatever `expectedVersion` says.
      const lock = canEditContentFields(
        row.listingStatus,
        row.availabilityStatus,
      );
      if (!lock.allowed) {
        return deny(
          lock.code,
          lock.code === "EDIT_LOCKED_BY_RESERVATION"
            ? editLockedByReservation()
            : donationNotEditable(),
        );
      }

      if (row.aggregateVersion !== input.expectedVersion) {
        throw versionConflict(row.aggregateVersion);
      }

      const plan = planEdit(row, input.fields);
      const issues = collectIssues(plan.toValidate, deps.policy, now);
      if (issues.length > 0) {
        throw badRequest("The request is invalid.", { issues });
      }

      if (plan.changed.length === 0) {
        return {
          kind: "done",
          result: {
            status: 200,
            body: toDonationRepresentation(row),
            changed: false,
          },
        };
      }

      const published = row.listingStatus === "PUBLISHED";
      const declarationPolicyVersion = deps.policy.declarationPolicyVersion;
      if (published) {
        if (declarationPolicyVersion === undefined) throw policyNotConfigured();
        if (input.declarationPolicyVersion === undefined) {
          throw badRequest("The request is invalid.", {
            issues: [{ field: "declarationPolicyVersion", code: "REQUIRED" }],
          });
        }
        if (input.declarationPolicyVersion !== declarationPolicyVersion) {
          throw badRequest("The request is invalid.", {
            issues: [{ field: "declarationPolicyVersion", code: "MISMATCH" }],
          });
        }
        // FR-016: the edit must leave the donation publishable.
        const [publicLocation, privateLocation] = await Promise.all([
          repositories.locations.findPublic(scope, donationId),
          repositories.locations.findPrivate(scope, donationId),
        ]);
        const deadline =
          input.fields.collectionDeadlineAt ?? row.collectionDeadlineAt;
        const completeness = checkPublicationCompleteness(
          {
            foodName: input.fields.foodName ?? row.foodName,
            category: input.fields.categoryCode ?? row.categoryCode,
            quantity: plan.nextQuantity?.quantity ?? null,
            unit: plan.nextQuantity?.unitCode ?? null,
            hasPickupLocation:
              publicLocation !== null && privateLocation !== null,
            collectionDeadline: deadline,
            donorConfirmed: true,
          },
          deps.policy.categoryCatalog,
          now,
        );
        if (!completeness.complete) {
          throw donationIncomplete(completeness.missingFieldCodes);
        }
      }

      const updated = await repositories.donations.update(
        scope,
        donationId,
        input.expectedVersion,
        { ...plan.patch, updatedAt: now },
      );
      if (updated === null) throw versionConflict();
      const version = updated.aggregateVersion;

      await repositories.history.appendRevision(scope, donationId, {
        changedFieldCodes: plan.changed,
        donationVersion: version,
      });
      if (
        plan.nextQuantity !== null &&
        (plan.changed.includes("quantity") || plan.changed.includes("unitCode"))
      ) {
        await appendQuantityChangedIfAny(
          repositories.history,
          scope,
          row,
          plan.nextQuantity,
          version,
        );
      }
      await repositories.provenance.upsertMany(
        scope,
        donationId,
        provenanceFor(plan.changed, input.aiSuggestedFieldCodes ?? []),
        now,
      );

      if (published && declarationPolicyVersion !== undefined) {
        // PRV-003: one declaration per edit of a PUBLISHED donation, for the resulting version.
        await repositories.declarations.record(
          scope,
          donationId,
          declarationPolicyVersion,
          version,
        );
      }

      await audit.record({
        actor: scope.userId,
        action: "DONATION_UPDATED",
        resource: `donation:${donationId}`,
        outcome: "SUCCESS",
        ...correlation,
        metadata: {
          donationId,
          donorOrganizationId: scope.organizationId,
          aggregateVersion: version,
          changedFieldCodes: plan.changed,
        },
      });

      if (published) {
        const holds = await repositories.holds.listActive(scope, donationId);
        const reservable =
          updated.collectionDeadlineAt !== null &&
          updated.currentQuantity !== null &&
          evaluateReservable({
            listingStatus: updated.listingStatus,
            availabilityStatus: updated.availabilityStatus,
            activeHolds: holds.map((hold) => hold.kind as HoldKind),
            collectionDeadline: updated.collectionDeadlineAt,
            now,
            currentQuantity: Number(updated.currentQuantity),
          }).reservable;
        await outbox.add(
          buildDonationUpdated(
            {
              donationId,
              aggregateVersion: version,
              reservable,
              changedFieldCodes: plan.changed,
            },
            {
              correlationId: command.correlationId ?? generateCorrelationId(),
              occurredAt: now.toISOString(),
            },
          ),
        );
      }

      return {
        kind: "done",
        result: {
          status: 200,
          body: toDonationRepresentation(updated),
          changed: true,
        },
      };
    },
  );

  if (outcome.kind === "rejected") throw outcome.error;
  return outcome.result;
}
