import { createHash } from "node:crypto";
import type { DonationPolicyConfig } from "../infrastructure/policy/policy-config.ts";

/** One catalog in the reference-data response. An unconfigured catalog has no `version` and no `values`. */
export type CatalogView =
  | { readonly configured: false }
  | {
      readonly configured: true;
      readonly version: string;
      readonly values: readonly string[];
    };

export interface ReferenceData {
  readonly catalogs: {
    readonly categories: CatalogView;
    readonly units: CatalogView;
    readonly foodConditions: CatalogView;
    readonly allergens: CatalogView;
    readonly storageCodes: CatalogView;
    readonly handlingCodes: CatalogView;
  };
}

/**
 * The policy configuration carries no explicit catalog version, so the version is derived from the
 * content: the same values always give the same version and any change gives a new one. No version
 * number is invented.
 */
export function catalogVersion(values: readonly string[]): string {
  const digest = createHash("sha256")
    .update(JSON.stringify(values))
    .digest("hex");
  return `sha256:${digest.slice(0, 16)}`;
}

function view(catalog: ReadonlySet<string> | undefined): CatalogView {
  if (catalog === undefined) return { configured: false };
  const values = [...catalog].sort();
  return { configured: true, version: catalogVersion(values), values };
}

/** FR-105: each configured catalog with its version, `configured: false` and no values otherwise. */
export function getReferenceData(policy: DonationPolicyConfig): ReferenceData {
  return {
    catalogs: {
      categories: view(policy.categoryCatalog),
      units: view(policy.unitCatalog),
      foodConditions: view(policy.foodConditionCatalog),
      allergens: view(policy.allergenCatalog),
      storageCodes: view(policy.storageCatalog),
      handlingCodes: view(policy.handlingCatalog),
    },
  };
}
