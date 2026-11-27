import { Ajv2020 } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import errorEnvelopeSchema from "../schemas/error-envelope.schema.json" with { type: "json" };
import eventEnvelopeSchema from "../schemas/event-envelope.schema.json" with { type: "json" };
import { findPrivateData } from "./private-data-guard.ts";
import type { PrivateDataFinding } from "./private-data-guard.ts";

export interface ErrorEnvelope {
  error: {
    code: string;
    message: string;
    correlationId: string;
    details?: Record<string, unknown>;
  };
}

export interface EventEnvelope {
  eventId: string;
  eventType: string;
  schemaVersion: number;
  occurredAt: string;
  correlationId: string;
  causationId: string | null;
  producer: string;
  aggregateId: string;
  payload: Record<string, unknown>;
}

export type ValidationResult =
  | { valid: true }
  | { valid: false; errors: string[]; privateData: PrivateDataFinding[] };

const ajv = new Ajv2020({ allErrors: true, strict: true });
// ajv-formats ships a CommonJS default export; the cast keeps NodeNext interop type-safe.
(addFormats as unknown as (instance: Ajv2020) => void)(ajv);

const checkError = ajv.compile<ErrorEnvelope>(errorEnvelopeSchema);
const checkEvent = ajv.compile<EventEnvelope>(eventEnvelopeSchema);

function result(
  schemaOk: boolean,
  schemaErrors: { instancePath: string; message?: string }[] | null | undefined,
  guarded: unknown,
): ValidationResult {
  const privateData = findPrivateData(guarded);
  if (schemaOk && privateData.length === 0) return { valid: true };
  const errors = (schemaErrors ?? []).map(
    (e) => `${e.instancePath || "/"} ${e.message ?? "invalid"}`,
  );
  for (const finding of privateData)
    errors.push(`${finding.path} private data (${finding.reason})`);
  return { valid: false, errors, privateData };
}

export function validateErrorEnvelope(value: unknown): ValidationResult {
  const ok = checkError(value);
  const details =
    typeof value === "object" && value !== null && "error" in value
      ? (value as { error?: { details?: unknown } }).error?.details
      : undefined;
  return result(ok, checkError.errors, details);
}

export function validateEventEnvelope(value: unknown): ValidationResult {
  const ok = checkEvent(value);
  const payload =
    typeof value === "object" && value !== null
      ? (value as { payload?: unknown }).payload
      : undefined;
  return result(ok, checkEvent.errors, payload);
}

export { errorEnvelopeSchema, eventEnvelopeSchema };
