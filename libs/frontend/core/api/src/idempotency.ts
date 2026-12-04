/**
 * Idempotency keys (Requirements 20.5, 20.6, 11.6). Pure: no Angular, HTTP or storage import.
 *
 * One `Submission` is created per user-initiated submission and handed to every mutating call
 * that belongs to it. The key is fixed at creation, so every retry and the single post-refresh
 * replay of that submission send the same `Idempotency-Key`, and a new submission gets a new one.
 *
 * Mutating `ApiClient` methods take an `IdempotencyArg` as a required parameter. A caller that
 * omits it does not compile. An endpoint that takes no key states `idempotencyExempt(reason)`.
 */
import { generateCorrelationId } from "@pantryloop/frontend/shared/utilities";
import type { ApiRequestSpec, HttpMethod } from "./request-builder.ts";

export const IDEMPOTENCY_HEADER = "Idempotency-Key";

export const MUTATING_METHODS = ["POST", "PUT", "PATCH", "DELETE"] as const;
export type MutatingMethod = (typeof MUTATING_METHODS)[number];
export type SafeMethod = Exclude<HttpMethod, MutatingMethod>;

export const isMutatingMethod = (
  method: HttpMethod,
): method is MutatingMethod =>
  (MUTATING_METHODS as readonly string[]).includes(method);

declare const submissionBrand: unique symbol;
declare const exemptBrand: unique symbol;

/** One user-initiated submission. Immutable; the key never changes. */
export interface Submission {
  readonly [submissionBrand]: true;
  readonly key: string;
}

/** Explicit statement that an endpoint takes no idempotency key. */
export interface IdempotencyExempt {
  readonly [exemptBrand]: true;
  readonly reason: string;
}

/** The required argument of every mutating call. */
export type IdempotencyArg = Submission | IdempotencyExempt;

/** Creates the handle for one submission. `newKey` is replaceable in tests. */
export const createSubmission = (
  newKey: () => string = generateCorrelationId,
): Submission => {
  const key = newKey();
  if (!/^[\x21-\x7E]{1,128}$/.test(key))
    throw new RangeError(
      "Idempotency key must be 1 to 128 printable ASCII characters.",
    );
  return Object.freeze({ key }) as unknown as Submission;
};

/** The escape for endpoints that take no key (for example the auth endpoints). A reason is required. */
export const idempotencyExempt = (reason: string): IdempotencyExempt => {
  if (reason.trim() === "")
    throw new RangeError("An idempotency exemption needs a reason.");
  return Object.freeze({ reason }) as unknown as IdempotencyExempt;
};

export const isIdempotencyExempt = (
  value: IdempotencyArg,
): value is IdempotencyExempt => "reason" in value;

/** A call spec for a method that does not mutate state. */
export type SafeCallSpec = Omit<ApiRequestSpec, "method"> & {
  readonly method: SafeMethod;
  readonly idempotency?: never;
};
/** A call spec for a mutating method. The idempotency argument is required. */
export type MutatingCallSpec = Omit<ApiRequestSpec, "method"> & {
  readonly method: MutatingMethod;
  readonly idempotency: IdempotencyArg;
};
export type ApiCallSpec = SafeCallSpec | MutatingCallSpec;

/**
 * Returns the spec the request builder receives. A submission sets `Idempotency-Key`; an exemption
 * sends none. Any caller-supplied `Idempotency-Key` header is dropped, so the handle is the only source.
 */
export const applyIdempotency = (spec: ApiCallSpec): ApiRequestSpec => {
  const { idempotency, ...rest } = spec;
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(rest.headers ?? {})) {
    if (name.toLowerCase() !== "idempotency-key") headers[name] = value;
  }
  if (
    isMutatingMethod(rest.method) &&
    idempotency !== undefined &&
    !isIdempotencyExempt(idempotency)
  ) {
    headers[IDEMPOTENCY_HEADER] = idempotency.key;
  }
  return { ...rest, headers };
};
