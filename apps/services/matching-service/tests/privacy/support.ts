// Shared helpers of the PL-006 privacy suite (task 12.1, AC-015). Everything here is synthetic.
import assert from "node:assert/strict";
import { findPrivateData } from "@pantryloop/contracts";

/**
 * Values that stand in for private data. They are put into requests, events and snapshots that Matching must
 * refuse, drop or never store, and are then searched for in every response, log line, audit row, outbox row and
 * projection row. The coordinate canaries have more decimals than any public fixture.
 */
export const CANARY = Object.freeze({
  address: "CANARY-ADDR-7731 Synthetic Lane 42",
  phone: "+91 90000 71717",
  email: "canary.contact@example.invalid",
  contactPerson: "CANARY Contact Person",
  exactLat: 23.456789123456,
  exactLng: 72.987654321098,
});

/** Text forms of every canary that must never appear in output. */
export const CANARY_TEXTS: readonly string[] = Object.freeze([
  CANARY.address,
  "CANARY-ADDR",
  CANARY.phone,
  "90000 71717",
  CANARY.email,
  CANARY.contactPerson,
  String(CANARY.exactLat),
  String(CANARY.exactLng),
  "23.4567891",
  "72.9876543",
]);

/** The private fields a hostile or careless caller might send. Used as extra properties in bodies and events. */
export const PRIVATE_EXTRAS = Object.freeze({
  exactAddress: CANARY.address,
  exactLat: CANARY.exactLat,
  exactLng: CANARY.exactLng,
  contactPhone: CANARY.phone,
  contactEmail: CANARY.email,
  contactPerson: CANARY.contactPerson,
  pickupInstructions: `Ring the bell, ask for ${CANARY.contactPerson}`,
});

/** Property names that mean an exact address, exact coordinates or a contact. */
const FORBIDDEN_KEY =
  /(address|street|phone|mobile|e-?mail|contact|exact|pickupinstruction|instructions|privatelat|privatelng|privatelocation)/i;

/** Every property name in a JSON value, at any depth. */
export function keysOf(value: unknown): string[] {
  const keys: string[] = [];
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(walk);
    } else if (typeof node === "object" && node !== null) {
      for (const [key, child] of Object.entries(node)) {
        keys.push(key);
        walk(child);
      }
    }
  };
  walk(value);
  return keys;
}

/**
 * Fails when `text` (a response body, a log line, a row dump) carries a canary value, a private-looking
 * property name, or anything the shared private-data guard flags. Non-JSON text is only searched for canaries.
 */
export function assertNoPrivateData(label: string, text: string): void {
  for (const canary of CANARY_TEXTS) {
    assert.ok(!text.includes(canary), `${label}: contains a private value`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return;
  }
  const badKeys = keysOf(parsed).filter((key) => FORBIDDEN_KEY.test(key));
  assert.deepEqual(badKeys, [], `${label}: private-looking property names`);
  assert.deepEqual(
    findPrivateData(parsed),
    [],
    `${label}: flagged by the private-data guard`,
  );
}

/** Collects log lines written through `createLogger({ write })`. */
export class LogCapture {
  readonly lines: string[] = [];
  readonly write = (line: string): void => {
    this.lines.push(line);
  };
}

/** Decimal digits after the point in the shortest text form of a number. */
export function decimalPlaces(value: number): number {
  const text = String(value);
  if (text.includes("e")) return 20;
  return text.split(".")[1]?.length ?? 0;
}
