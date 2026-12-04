// Validates the contract artefacts. Run: node libs/contracts/scripts/validate-contracts.ts [--require-openapi]
//  - envelope schemas compile under strict Ajv (done on import of ../src/index.ts)
//  - every events/**/*.schema.json is valid JSON and compiles as a JSON Schema
//  - every service has an api/<service>/ directory
//  - every existing openapi.yaml parses and declares OpenAPI 3.x
//  - with --require-openapi, a missing openapi.yaml is an error (CI gate once task 8 lands)
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { parse } from "yaml";
import { OPENAPI_LOCATIONS } from "../src/index.ts";

const libRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(libRoot, "..", "..");
const requireOpenapi = process.argv.includes("--require-openapi");
const errors: string[] = [];
const notes: string[] = [];

function* walk(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) yield* walk(full);
    else yield full;
  }
}

const eventsDir = join(libRoot, "events");
let eventSchemas = 0;
if (existsSync(eventsDir)) {
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  (addFormats as unknown as (instance: Ajv2020) => void)(ajv);
  for (const file of walk(eventsDir)) {
    if (!file.endsWith(".schema.json")) continue;
    eventSchemas += 1;
    try {
      ajv.compile(JSON.parse(readFileSync(file, "utf8")) as object);
    } catch (e) {
      errors.push(`${file}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}
// Registered event payload schemas that must exist (organization-service, PL-003 EVT-003).
const REQUIRED_EVENT_SCHEMAS = [
  "OrganizationRegistered",
  "OrganizationPublicProfileChanged",
  "OrganizationVerified",
  "OrganizationRejected",
  "OrganizationSuspended",
  "OrganizationReactivated",
  "VerificationSubmitted",
  "NgoCapabilitiesChanged",
  "OrganizationServiceAreaChanged",
  "MembershipChanged",
  "AuditEventRecorded",
  // reservation-service (PL-007 EVT-002, EVT-003, EVT-005, EVT-006)
  "DonationReserved",
  "ReservationAccepted",
  "ReservationExpired",
  "ReservationCancelled",
  "PickupDetailsAuthorized",
  // fulfillment-service (PL-008 EVT-003)
  "DeliveryTaskCreated",
  "DeliveryTaskAssigned",
  "DeliveryTaskReassigned",
  "FulfillmentPickedUp",
  "FulfillmentDelivered",
  "RecipientReceiptConfirmed",
  "DonationCompleted",
  "QuantityDiscrepancyReported",
  "VerifiedQuantityCorrected",
  "IncidentOpened",
  "IncidentResolved",
  "PickupDetailsRevoked",
];
for (const name of REQUIRED_EVENT_SCHEMAS) {
  if (!existsSync(join(eventsDir, `${name}.v1.schema.json`)))
    errors.push(`missing libs/contracts/events/${name}.v1.schema.json`);
}
notes.push(`envelope schemas: ok, event payload schemas: ${eventSchemas}`);

for (const [service, location] of Object.entries(OPENAPI_LOCATIONS)) {
  if (!existsSync(join(libRoot, "api", service)))
    errors.push(`missing libs/contracts/api/${service}/`);
  const file = resolve(repoRoot, location);
  if (!existsSync(file)) {
    if (requireOpenapi) errors.push(`missing ${location}`);
    else notes.push(`pending ${location}`);
    continue;
  }
  try {
    const doc = parse(readFileSync(file, "utf8")) as {
      openapi?: unknown;
    } | null;
    if (
      typeof doc?.openapi !== "string" ||
      !/^3\.\d+\.\d+$/.test(doc.openapi)
    ) {
      errors.push(`${location}: "openapi" must be a 3.x version string`);
    }
  } catch (e) {
    errors.push(`${location}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

for (const note of notes) console.log(note);
if (errors.length > 0) {
  for (const error of errors) console.error(`ERROR ${error}`);
  process.exit(1);
}
console.log("contracts: ok");
