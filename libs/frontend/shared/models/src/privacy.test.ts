// Privacy guards for the shared models (Requirements 29.1, 29.2, 29.7).
//
// PENDING: the marketplace view-model types (for example a marketplace listing view) do not
// exist yet. When they are added to models.ts and exported from index.ts, add them to
// `PUBLIC_VIEW_MODEL_CHECKS` below. Until then the marketplace checks cover the existing
// public type (PublicLocation) and the source scan covers every type declared in models.ts.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import type { PrivateLocationDisclosure, PublicLocation } from "./index.ts";

// ---- Compile-time assertions -------------------------------------------------------------

/** Field names that must never appear on a public (marketplace-facing) type. */
type ForbiddenPublicFieldPattern =
  | `${string}address${string}`
  | `${string}exact${string}`
  | `${string}contact${string}`
  | `${string}phone${string}`
  | `${string}mobile${string}`
  | `${string}email${string}`;

/** Resolves to the offending keys. `never` means the type is clean. */
type ForbiddenKeys<T> = Extract<
  Lowercase<keyof T & string>,
  ForbiddenPublicFieldPattern
>;

/** Compile error unless T is `never`. */
type AssertNever<T extends never> = T;

type PublicLocationHasNoPrivateFields = AssertNever<
  ForbiddenKeys<PublicLocation>
>;

/** Public and private location must not share a field name. */
type SharedLocationKeys = keyof PublicLocation &
  keyof PrivateLocationDisclosure;
type LocationTypesShareNoKeys = AssertNever<SharedLocationKeys>;

/** Neither location type may be assignable to the other (they are never one payload shape). */
type IsAssignable<A, B> = [A] extends [B] ? true : false;
type PublicNotPrivate =
  IsAssignable<PublicLocation, PrivateLocationDisclosure> extends false
    ? true
    : never;
type PrivateNotPublic =
  IsAssignable<PrivateLocationDisclosure, PublicLocation> extends false
    ? true
    : never;

/** A type combining both location shapes must not be introduced: its keys would include both. */
type CombinesPublicAndPrivate<T> = [keyof PublicLocation] extends [keyof T]
  ? [keyof PrivateLocationDisclosure] extends [keyof T]
    ? true
    : false
  : false;
type PublicLocationIsNotCombined =
  CombinesPublicAndPrivate<PublicLocation> extends false ? true : never;
type PrivateLocationIsNotCombined =
  CombinesPublicAndPrivate<PrivateLocationDisclosure> extends false
    ? true
    : never;

// Reference the aliases so `noUnusedLocals` stays satisfied and failures surface at typecheck.
export type CompileTimeGuards = [
  PublicLocationHasNoPrivateFields,
  LocationTypesShareNoKeys,
  PublicNotPrivate,
  PrivateNotPublic,
  PublicLocationIsNotCombined,
  PrivateLocationIsNotCombined,
];

// Exhaustive field list so a new PublicLocation field forces a conscious review of this test.
const publicLocationFields = [
  "localityLabel",
  "approxLat",
  "approxLng",
] as const satisfies readonly (keyof PublicLocation)[];
type MissingPublicField = Exclude<
  keyof PublicLocation,
  (typeof publicLocationFields)[number]
>;
export type PublicLocationFieldsAreExhaustive = AssertNever<MissingPublicField>;

// ---- Source scans ------------------------------------------------------------------------

const here = dirname(fileURLToPath(import.meta.url));
const sharedRoot = join(here, "..", "..");

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name !== "node_modules" && name !== "coverage")
        out.push(...walk(full));
    } else {
      out.push(full);
    }
  }
  return out;
}

const FORBIDDEN_FIELD = /address|exact|contact|phone|mobile|e-?mail/i;
const PUBLIC_MARKER = /^approx|^locality/i;
const PRIVATE_MARKER = /^exact|address$/i;

interface Declaration {
  readonly name: string;
  readonly fields: readonly string[];
}

/** Extracts `interface X { ... }` bodies and their field names from a source string. */
function readInterfaces(source: string): Declaration[] {
  const result: Declaration[] = [];
  const pattern = /export\s+interface\s+(\w+)(?:<[^>]*>)?\s*\{([\s\S]*?)\n\}/g;
  for (const match of source.matchAll(pattern)) {
    const fields = [
      ...(match[2] ?? "").matchAll(/^\s*(?:readonly\s+)?(\w+)\??\s*:/gm),
    ].map((m) => m[1] ?? "");
    result.push({ name: match[1] ?? "", fields });
  }
  return result;
}

const modelsSource = readFileSync(join(here, "models.ts"), "utf8");
const declarations = readInterfaces(modelsSource);

/** Interfaces that are allowed to carry private-location fields, by name. */
const PRIVATE_BY_DESIGN = new Set(["PrivateLocationDisclosure"]);

/**
 * Marketplace view-model interfaces. PENDING: none exist yet. Add the names here once they
 * are declared in models.ts; the test below then asserts each has no forbidden field.
 */
const PUBLIC_VIEW_MODEL_CHECKS: readonly string[] = [];

describe("marketplace view models carry no private fields (Requirement 29.1)", () => {
  test("PublicLocation has no address, private coordinate, contact, phone or email field", () => {
    const publicLocation = declarations.find(
      (d) => d.name === "PublicLocation",
    );
    expect(publicLocation?.fields).toEqual([...publicLocationFields]);
    expect(
      publicLocation?.fields.filter((f) => FORBIDDEN_FIELD.test(f)),
    ).toEqual([]);
  });

  test("every registered marketplace view model is clean (pending: none registered yet)", () => {
    for (const name of PUBLIC_VIEW_MODEL_CHECKS) {
      const declaration = declarations.find((d) => d.name === name);
      expect(
        declaration,
        `${name} must be declared in models.ts`,
      ).toBeDefined();
      expect(
        declaration?.fields.filter((f) => FORBIDDEN_FIELD.test(f)),
      ).toEqual([]);
    }
  });

  test("no interface other than PrivateLocationDisclosure declares a private-looking field", () => {
    const offenders = declarations
      .filter((d) => !PRIVATE_BY_DESIGN.has(d.name))
      .flatMap((d) =>
        d.fields
          .filter((f) => FORBIDDEN_FIELD.test(f))
          .map((f) => `${d.name}.${f}`),
      );
    expect(offenders).toEqual([]);
  });
});

describe("public and private location never share a type (Requirement 29.2)", () => {
  test("PrivateLocationDisclosure declares only private fields and PublicLocation only public ones", () => {
    const priv = declarations.find(
      (d) => d.name === "PrivateLocationDisclosure",
    );
    const pub = declarations.find((d) => d.name === "PublicLocation");
    expect(priv?.fields.some((f) => PUBLIC_MARKER.test(f))).toBe(false);
    expect(pub?.fields.some((f) => PRIVATE_MARKER.test(f))).toBe(false);
  });

  test("no declared interface mixes public and private location fields", () => {
    const mixed = declarations
      .filter(
        (d) =>
          d.fields.some((f) => PUBLIC_MARKER.test(f)) &&
          d.fields.some((f) => PRIVATE_MARKER.test(f)),
      )
      .map((d) => d.name);
    expect(mixed).toEqual([]);
  });

  test("the mixed-type detector flags a combined declaration", () => {
    const combined = readInterfaces(
      "export interface Bad {\n  readonly approxLat: number;\n  readonly exactAddress: string;\n}",
    );
    const flagged = combined.filter(
      (d) =>
        d.fields.some((f) => PUBLIC_MARKER.test(f)) &&
        d.fields.some((f) => PRIVATE_MARKER.test(f)),
    );
    expect(flagged.map((d) => d.name)).toEqual(["Bad"]);
  });
});

describe("shared UI and forms render no phone or email by default (Requirement 29.7)", () => {
  // Passes vacuously while these libraries have no such bindings; fails once one appears.
  const PHONE_EMAIL_BINDING =
    /(\{\{[^}]*\b\w*(phone|mobile|e-?mail)\w*)|(\[(?:innerText|textContent|innerHTML|text|value)\]\s*=\s*"[^"]*\b\w*(phone|mobile|e-?mail))|(\.(phone|mobile|email|phoneNumber|emailAddress)\b)/i;

  const sources = ["ui", "forms"].flatMap((lib) =>
    walk(join(sharedRoot, lib, "src")).filter(
      (f) => /\.(ts|html)$/.test(f) && !/\.test\.ts$/.test(f),
    ),
  );

  test("scans at least the library entry points", () => {
    expect(sources.length).toBeGreaterThan(0);
  });

  test("no non-test source in shared/ui or shared/forms binds a phone number or email", () => {
    const offenders = sources.filter((file) =>
      PHONE_EMAIL_BINDING.test(readFileSync(file, "utf8")),
    );
    expect(offenders).toEqual([]);
  });

  test("the scan pattern detects a template that renders an email", () => {
    expect(PHONE_EMAIL_BINDING.test("<span>{{ user.email }}</span>")).toBe(
      true,
    );
    expect(
      PHONE_EMAIL_BINDING.test("<span>{{ contact.phoneNumber }}</span>"),
    ).toBe(true);
    expect(
      PHONE_EMAIL_BINDING.test("<span>{{ 'common.save' | t }}</span>"),
    ).toBe(false);
  });
});
