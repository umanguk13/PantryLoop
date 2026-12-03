import { Injectable, inject } from "@angular/core";
import {
  API_CLIENT,
  normalizeNonEnvelopeFailure,
  type ApiResponse,
  type Submission,
} from "@pantryloop/frontend/core/api";
import { z } from "zod";

const field = (max: number) =>
  z.string({ error: "donation.invalid" }).trim().max(max, "donation.invalid");
const instantField = field(64).refine(
  (v) => v === "" || Number.isFinite(Date.parse(v)),
  "donation.invalid",
);
export const donationFormSchema = z
  .object({
    foodName: field(200).min(1, "donation.required"),
    description: field(2000),
    categoryCode: field(64),
    foodConditionCode: field(64),
    quantity: field(32).refine(
      (v) => {
        if (v === "") return true;
        const quantity = Number(v);
        return (
          Number.isFinite(quantity) &&
          quantity > 0 &&
          quantity <= 999_999_999 &&
          Math.abs(quantity * 1000 - Math.round(quantity * 1000)) < 1e-6
        );
      },
      "donation.invalid",
    ),
    unitCode: field(64),
    allergenMode: z.enum(["", "LISTED", "NONE_DECLARED", "UNKNOWN"], {
      error: "donation.invalid",
    }),
    allergenCodes: field(4096),
    storageCodes: field(4096),
    handlingCodes: field(4096),
    preparedAt: instantField,
    useByAt: instantField,
    collectionWindowStartAt: instantField,
    collectionDeadlineAt: instantField,
  })
  .superRefine((v, ctx) => {
    if ((v.quantity === "") !== (v.unitCode === ""))
      ctx.addIssue({
        code: "custom",
        path: [v.quantity === "" ? "quantity" : "unitCode"],
        message: "donation.quantityUnit",
      });
  });
// i18n-used: donation.invalid, donation.required, donation.quantityUnit
export type DonationForm = z.infer<typeof donationFormSchema>;
export const pickupSchema = z.object({
  exactAddress: field(500).min(1, "donation.requiredAddress"),
  exactLat: field(32)
    .min(1, "donation.invalid")
    .refine(
      (v) => Number.isFinite(Number(v)) && Number(v) >= -90 && Number(v) <= 90,
      "donation.invalid",
    ),
  exactLng: field(32)
    .min(1, "donation.invalid")
    .refine(
      (v) =>
        Number.isFinite(Number(v)) && Number(v) >= -180 && Number(v) <= 180,
      "donation.invalid",
    ),
  pickupInstructions: field(1000),
  publicLabel: field(200),
  localityLabel: field(200),
});
export const emptyPickupForm = {
  exactAddress: "",
  exactLat: "",
  exactLng: "",
  pickupInstructions: "",
  publicLabel: "",
  localityLabel: "",
};
export type PickupForm = z.infer<typeof pickupSchema>;
// i18n-used: donation.requiredAddress
export const emptyDonationForm: DonationForm = {
  foodName: "",
  description: "",
  categoryCode: "",
  foodConditionCode: "",
  quantity: "",
  unitCode: "",
  allergenMode: "",
  allergenCodes: "",
  storageCodes: "",
  handlingCodes: "",
  preparedAt: "",
  useByAt: "",
  collectionWindowStartAt: "",
  collectionDeadlineAt: "",
};
export function donationBody(value: DonationForm) {
  return {
    foodName: value.foodName,
    ...(value.description === "" ? {} : { description: value.description }),
    ...(value.categoryCode === "" ? {} : { categoryCode: value.categoryCode }),
    ...(value.foodConditionCode === ""
      ? {}
      : { foodConditionCode: value.foodConditionCode }),
    ...(value.quantity === ""
      ? {}
      : { quantity: Number(value.quantity), unitCode: value.unitCode }),
    ...(value.allergenMode === "" ? {} : { allergenMode: value.allergenMode }),
    ...Object.fromEntries(
      (["allergenCodes", "storageCodes", "handlingCodes"] as const)
        .filter((key) => value[key] !== "")
        .map((key) => [
          key,
          [
            ...new Set(
              value[key]
                .split(",")
                .map((v) => v.trim())
                .filter(Boolean),
            ),
          ],
        ]),
    ),
    ...Object.fromEntries(
      (
        [
          "preparedAt",
          "useByAt",
          "collectionWindowStartAt",
          "collectionDeadlineAt",
        ] as const
      )
        .filter((key) => value[key] !== "")
        .map((key) => [key, new Date(value[key]).toISOString()]),
    ),
  };
}
export const listingStatus = z.enum([
  "DRAFT",
  "PUBLISHED",
  "PAUSED",
  "CANCELLED",
  "EXPIRED",
]);
const donation = z.object({
  id: z.uuid(),
  version: z.number().int().positive(),
  foodName: z.string(),
  listingStatus,
  availabilityStatus: z.enum(["AVAILABLE", "RESERVED", "COMPLETED"]),
  description: z.string().nullable(),
  categoryCode: z.string().nullable(),
  foodConditionCode: z.string().nullable(),
  quantity: z.number().nullable(),
  unitCode: z.string().nullable(),
  allergenMode: z.enum(["LISTED", "NONE_DECLARED", "UNKNOWN"]).nullable(),
  allergenCodes: z.array(z.string()),
  storageCodes: z.array(z.string()),
  handlingCodes: z.array(z.string()),
  preparedAt: z.iso.datetime({ offset: true }).nullable(),
  useByAt: z.iso.datetime({ offset: true }).nullable(),
  collectionWindowStartAt: z.iso.datetime({ offset: true }).nullable(),
  collectionDeadlineAt: z.iso.datetime({ offset: true }).nullable(),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
});
export type Donation = z.infer<typeof donation>;
export function unsupportedClears(
  value: DonationForm,
  current: Donation,
): (keyof DonationForm)[] {
  const fields = [
    "categoryCode",
    "foodConditionCode",
    "quantity",
    "unitCode",
    "allergenMode",
    "preparedAt",
    "useByAt",
    "collectionWindowStartAt",
    "collectionDeadlineAt",
  ] as const;
  return fields.filter((key) => value[key] === "" && current[key] !== null);
}
const catalog = z.object({
  configured: z.boolean(),
  values: z.array(z.string()).optional(),
  version: z.string().optional(),
});
const references = z.object({
  catalogs: z.object({
    categories: catalog,
    units: catalog,
    foodConditions: catalog,
    allergens: catalog,
    storageCodes: catalog,
    handlingCodes: catalog,
  }),
});
export type DonationReferences = z.infer<typeof references>["catalogs"];
const image = z.object({
  id: z.uuid(),
  contentType: z.string(),
  sizeBytes: z.number(),
  position: z.number(),
});
const history = z.object({
  id: z.uuid(),
  kind: z.enum(["STATUS", "QUANTITY", "REVISION"]),
  occurredAt: z.string(),
  toListingStatus: z.string().nullable().optional(),
  toAvailabilityStatus: z.string().nullable().optional(),
  reasonCode: z.string().nullable().optional(),
  changeKind: z.string().optional(),
  newQuantity: z.number().optional(),
  newUnitCode: z.string().optional(),
  changedFieldCodes: z.array(z.string()).optional(),
});
function decode<T>(response: ApiResponse, schema: z.ZodType<T>): T {
  const parsed = schema.safeParse(response.body);
  if (!parsed.success)
    throw normalizeNonEnvelopeFailure({
      kind: "contract",
      status: response.status,
      correlationIdHeader: response.correlationId ?? null,
    });
  return parsed.data;
}

// @no-session-data: stateless central-client adapter; session data lives in DonationStore
@Injectable()
export class DonationApi {
  private readonly client = inject(API_CLIENT);
  async list(status: string, cursor: string | null, signal: AbortSignal) {
    return decode(
      await this.client.get("/donations", {
        query: {
          ...(status ? { listingStatus: status } : {}),
          ...(cursor ? { cursor } : {}),
          limit: 20,
        },
        signal,
      }),
      z.object({ items: z.array(donation), nextCursor: z.string().nullable() }),
    );
  }
  async references(signal: AbortSignal) {
    return decode(
      await this.client.get("/donations/reference-data", { signal }),
      references,
    ).catalogs;
  }
  async read(id: string, signal: AbortSignal) {
    return decode(
      await this.client.get(`/donations/${id}`, { signal }),
      donation,
    );
  }
  async save(
    value: DonationForm,
    current: Donation | null,
    submission: Submission,
    signal: AbortSignal,
    declarationPolicyVersion?: string,
  ) {
    const body = donationBody(value);
    return decode(
      current === null
        ? await this.client.post("/donations", body, submission, { signal })
        : await this.client.patch(
            `/donations/${current.id}`,
            {
              ...body,
              ...(value.description === "" && current.description !== null
                ? { description: "" }
                : {}),
              ...Object.fromEntries(
                (["allergenCodes", "storageCodes", "handlingCodes"] as const)
                  .filter((key) => value[key] === "" && current[key].length > 0)
                  .map((key) => [key, []]),
              ),
              expectedVersion: current.version,
              ...(current.listingStatus === "PUBLISHED" && declarationPolicyVersion
                ? { declarationPolicyVersion }
                : {}),
            },
            submission,
            { signal },
          ),
      donation,
    );
  }
  async action(
    current: Donation,
    action: "publish" | "pause" | "resume" | "cancel",
    details: { declarationPolicyVersion?: string; reasonCode?: string },
    submission: Submission,
    signal: AbortSignal,
  ) {
    return decode(
      await this.client.post(
        `/donations/${current.id}/${action}`,
        { expectedVersion: current.version, ...details },
        submission,
        { signal },
      ),
      donation,
    );
  }
  async images(id: string, signal: AbortSignal) {
    return decode(
      await this.client.get(`/donations/${id}/images`, { signal }),
      z.object({ images: z.array(image) }),
    ).images;
  }
  async upload(
    id: string,
    file: File,
    submission: Submission,
    signal: AbortSignal,
  ) {
    const body = new FormData();
    body.append("file", file);
    return decode(
      await this.client.post(`/donations/${id}/images`, body, submission, {
        signal,
      }),
      image.extend({
        donationId: z.uuid(),
        version: z.number().int().positive(),
      }),
    );
  }
  async history(id: string, cursor: string | null, signal: AbortSignal) {
    return decode(
      await this.client.get(`/donations/${id}/history`, {
        query: { limit: 20, ...(cursor ? { cursor } : {}) },
        signal,
      }),
      z.object({ items: z.array(history), nextCursor: z.string().nullable() }),
    );
  }
  async pickup(
    id: string,
    value: PickupForm,
    submission: Submission,
    signal: AbortSignal,
  ) {
    return decode(
      await this.client.put(
        `/donations/${id}/pickup-location`,
        {
          exactAddress: value.exactAddress,
          exactLat: Number(value.exactLat),
          exactLng: Number(value.exactLng),
          ...(value.pickupInstructions
            ? { pickupInstructions: value.pickupInstructions }
            : {}),
          ...(value.publicLabel ? { publicLabel: value.publicLabel } : {}),
          ...(value.localityLabel
            ? { localityLabel: value.localityLabel }
            : {}),
        },
        submission,
        { signal },
      ),
      z.object({ donationId: z.uuid(), version: z.number().int().positive() }),
    );
  }
}
