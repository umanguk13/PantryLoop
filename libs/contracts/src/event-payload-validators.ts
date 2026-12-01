import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import type { ValidateFunction } from "ajv/dist/2020.js";

// Loads `events/<EventType>.v<schemaVersion>.schema.json` on first use, so services can validate a payload
// against its contract without declaring Ajv themselves.

export type EventPayloadCheck =
  | { readonly valid: true }
  | { readonly valid: false; readonly errors: readonly string[] };

const eventsDir = join(dirname(fileURLToPath(import.meta.url)), "..", "events");
const ajv = new Ajv2020({ allErrors: true, strict: true });
(addFormats as unknown as (instance: Ajv2020) => void)(ajv);
const cache = new Map<string, ValidateFunction | null>();

function load(
  eventType: string,
  schemaVersion: number,
): ValidateFunction | null {
  if (
    !/^[A-Z][A-Za-z0-9]*$/.test(eventType) ||
    !Number.isInteger(schemaVersion)
  )
    return null;
  const key = `${eventType}@${String(schemaVersion)}`;
  const cached = cache.get(key);
  if (cached !== undefined) return cached;
  const file = join(
    eventsDir,
    `${eventType}.v${String(schemaVersion)}.schema.json`,
  );
  const validate = existsSync(file)
    ? ajv.compile(JSON.parse(readFileSync(file, "utf8")) as object)
    : null;
  cache.set(key, validate);
  return validate;
}

/** True when a payload schema file exists for the event type and version. */
export function hasEventPayloadSchema(
  eventType: string,
  schemaVersion: number,
): boolean {
  return load(eventType, schemaVersion) !== null;
}

/** Validates a payload against its schema. An event type with no schema file is reported as invalid. */
export function validateEventPayload(
  eventType: string,
  schemaVersion: number,
  payload: unknown,
): EventPayloadCheck {
  const validate = load(eventType, schemaVersion);
  if (validate === null)
    return { valid: false, errors: ["no payload schema is registered"] };
  if (validate(payload)) return { valid: true };
  return {
    valid: false,
    errors: (validate.errors ?? []).map(
      (e) => `${e.instancePath || "/"} ${e.message ?? "invalid"}`,
    ),
  };
}
