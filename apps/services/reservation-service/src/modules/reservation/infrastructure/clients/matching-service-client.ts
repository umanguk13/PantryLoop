import type { ServiceIdentitySigner } from "@pantryloop/backend-common";
import { z } from "zod";
import type { ReservabilitySnapshot } from "./donation-service-client.ts";
import type { EligibilitySnapshot } from "./organization-service-client.ts";
import {
  callJson,
  createServiceTokenProvider,
  dependencyUnavailable,
  DEFAULT_OUTBOUND_TIMEOUT_MS,
  type OutboundCallContext,
  type StubAvailability,
} from "./outbound-http.ts";

export const ELIGIBILITY_FAILED_CHECKS = [
  "SERVICE_AREA",
  "FOOD_CATEGORY",
  "QUANTITY_CAPACITY",
  "HANDLING_STORAGE",
  "COLLECTION_READINESS",
  "COLLECTION_DEADLINE",
] as const;
export type EligibilityFailedCheck = (typeof ELIGIBILITY_FAILED_CHECKS)[number];

/** Eligibility_Evaluation (design.md). The first failed mandatory check, if any. */
export interface EligibilityEvaluation {
  readonly eligible: boolean;
  readonly policyVersion: string;
  readonly failedCheck?: EligibilityFailedCheck;
}

export interface MatchingServiceClient {
  evaluateEligibility(
    reservability: ReservabilitySnapshot,
    eligibility: EligibilitySnapshot,
    context?: OutboundCallContext,
  ): Promise<EligibilityEvaluation>;
}

/** Scope of Matching's `POST /internal/v1/eligibility/evaluate`. */
export const MATCHING_EVALUATE_SCOPE = "matching:evaluate";

const evaluationSchema = z
  .object({
    eligible: z.boolean(),
    policyVersion: z.string().min(1),
    failedCheck: z.enum(ELIGIBILITY_FAILED_CHECKS).optional(),
  })
  // An ineligible answer must say which check failed, and an eligible one must not name a failure.
  .refine((value) => value.eligible === (value.failedCheck === undefined));

export interface HttpMatchingServiceClientOptions {
  readonly baseUrl: string;
  readonly signer: Pick<ServiceIdentitySigner, "sign">;
  /** Audience of the outbound token (RESERVATION_MATCHING_TOKEN_AUDIENCE). */
  readonly audience: string;
  readonly tokenTtlSeconds?: number;
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
}

/**
 * `POST /internal/v1/eligibility/evaluate` with the design's body `{ reservability, eligibility }`.
 * Matching's current route validates a richer body (category, pickup window, approximate location), so the
 * body and response shape here are the design's proposal until the cross-spec change request is settled.
 */
export class HttpMatchingServiceClient implements MatchingServiceClient {
  private readonly options: HttpMatchingServiceClientOptions;
  private readonly getToken: () => Promise<string>;

  constructor(options: HttpMatchingServiceClientOptions) {
    this.options = options;
    this.getToken = createServiceTokenProvider({
      signer: options.signer,
      audience: options.audience,
      scopes: [MATCHING_EVALUATE_SCOPE],
      ...(options.tokenTtlSeconds !== undefined && {
        ttlSeconds: options.tokenTtlSeconds,
      }),
    });
  }

  async evaluateEligibility(
    reservability: ReservabilitySnapshot,
    eligibility: EligibilitySnapshot,
    context?: OutboundCallContext,
  ): Promise<EligibilityEvaluation> {
    const parsed = await callJson({
      dependency: "matching",
      baseUrl: this.options.baseUrl,
      path: "/internal/v1/eligibility/evaluate",
      method: "POST",
      body: { reservability, eligibility },
      getToken: this.getToken,
      schema: evaluationSchema,
      timeoutMs: this.options.timeoutMs ?? DEFAULT_OUTBOUND_TIMEOUT_MS,
      fetchImpl: this.options.fetchImpl ?? fetch,
      context,
    });
    return {
      eligible: parsed.eligible,
      policyVersion: parsed.policyVersion,
      ...(parsed.failedCheck !== undefined && {
        failedCheck: parsed.failedCheck,
      }),
    };
  }
}

export const STUB_POLICY_VERSION = "stub-policy-v1";

/**
 * Deterministic double. It does not re-implement Matching's rules: an organization is eligible unless a
 * failure was configured for it with `failFor`. No randomness, no clock.
 */
export class StubMatchingServiceClient
  implements MatchingServiceClient, StubAvailability
{
  private readonly failures = new Map<string, EligibilityFailedCheck>();
  private unavailable = false;
  readonly evaluations: {
    donationId: string;
    organizationId: string;
  }[] = [];

  /** Make every evaluation for this organization fail with the given check. */
  failFor(organizationId: string, check: EligibilityFailedCheck): void {
    this.failures.set(organizationId, check);
  }

  setUnavailable(unavailable: boolean): void {
    this.unavailable = unavailable;
  }

  evaluateEligibility(
    reservability: ReservabilitySnapshot,
    eligibility: EligibilitySnapshot,
    _context?: OutboundCallContext,
  ): Promise<EligibilityEvaluation> {
    this.evaluations.push({
      donationId: reservability.donationId,
      organizationId: eligibility.organizationId,
    });
    if (this.unavailable) {
      return Promise.reject(dependencyUnavailable("matching"));
    }
    const failedCheck = this.failures.get(eligibility.organizationId);
    return Promise.resolve(
      failedCheck === undefined
        ? { eligible: true, policyVersion: STUB_POLICY_VERSION }
        : {
            eligible: false,
            policyVersion: STUB_POLICY_VERSION,
            failedCheck,
          },
    );
  }
}
