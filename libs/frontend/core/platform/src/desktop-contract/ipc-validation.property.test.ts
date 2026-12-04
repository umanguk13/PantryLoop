import { propertyParameters } from "@pantryloop/frontend-test-tools/property";
import fc from "fast-check";
import { describe, expect, test } from "vitest";
import {
  IPC_CHANNELS,
  IPC_INVALID_PAYLOAD,
  type IpcChannelDef,
} from "./index.ts";

type GateResult =
  | { readonly ok: true; readonly data: unknown }
  | { readonly ok: false; readonly code: string };

/** Reference gate: what a Desktop_Main handler does before processing a payload. */
function gate(
  def: IpcChannelDef<unknown, unknown>,
  payload: unknown,
): GateResult {
  const parsed = def.request.safeParse(payload);
  return parsed.success
    ? { ok: true, data: parsed.data }
    : { ok: false, code: IPC_INVALID_PAYLOAD };
}

const validRequests: Record<string, Record<string, string>> = {
  "auth:login": { email: "a@b.c", password: "secret" },
  "auth:logout": {},
  "auth:refresh": {},
  "auth:get-token": {},
  "secure-storage:read": { key: "prefs.theme" },
  "secure-storage:write": { key: "prefs.theme", value: "dark" },
  "secure-storage:delete": { key: "prefs.theme" },
};

const channelArb = fc.constantFrom(...IPC_CHANNELS);
const nonStringArb = fc.oneof(
  fc.integer(),
  fc.boolean(),
  fc.constant(null),
  fc.constant(undefined),
  fc.array(fc.string(), { maxLength: 3 }),
  fc.dictionary(fc.string(), fc.string(), { maxKeys: 2 }),
);
const extraKeyArb = fc
  .string({ minLength: 1, maxLength: 12 })
  .filter((k) => k !== "__proto__");

function validExample(
  def: IpcChannelDef<unknown, unknown>,
): Record<string, unknown> {
  const example = validRequests[def.channel];
  if (example === undefined) throw new Error(`no example for ${def.channel}`);
  return { ...example };
}

describe("Property 9: IPC payload validation is an exact gate", () => {
  // Feature: pl-001-frontend-foundation, Property 9
  // **Validates: Requirements 27.3**
  test("every registered channel accepts its valid example", () => {
    for (const def of IPC_CHANNELS) {
      const result = gate(def, validExample(def));
      expect(result.ok).toBe(true);
    }
  });

  test("deleting a field rejects with the stable code", () => {
    fc.assert(
      fc.property(channelArb, fc.nat(), (def, pick) => {
        const example = validExample(def);
        const keys = Object.keys(example);
        fc.pre(keys.length > 0);
        delete example[keys[pick % keys.length] as string];
        expect(gate(def, example)).toEqual({
          ok: false,
          code: IPC_INVALID_PAYLOAD,
        });
      }),
      propertyParameters(),
    );
  });

  test("retyping a field rejects with the stable code", () => {
    fc.assert(
      fc.property(
        channelArb,
        fc.nat(),
        nonStringArb,
        (def, pick, replacement) => {
          const example = validExample(def);
          const keys = Object.keys(example);
          fc.pre(keys.length > 0);
          example[keys[pick % keys.length] as string] = replacement;
          expect(gate(def, example)).toEqual({
            ok: false,
            code: IPC_INVALID_PAYLOAD,
          });
        },
      ),
      propertyParameters(),
    );
  });

  test("adding a field rejects with the stable code", () => {
    fc.assert(
      fc.property(
        channelArb,
        extraKeyArb,
        fc.jsonValue(),
        (def, key, value) => {
          const example = validExample(def);
          fc.pre(!(key in example));
          example[key] = value;
          expect(gate(def, example)).toEqual({
            ok: false,
            code: IPC_INVALID_PAYLOAD,
          });
        },
      ),
      propertyParameters(),
    );
  });

  test("arbitrary payloads are accepted iff the schema accepts them, and never throw", () => {
    fc.assert(
      fc.property(channelArb, fc.anything(), (def, payload) => {
        const expected = def.request.safeParse(payload).success;
        const result = gate(def, payload);
        expect(result.ok).toBe(expected);
        if (!result.ok) expect(result.code).toBe(IPC_INVALID_PAYLOAD);
      }),
      propertyParameters(),
    );
  });

  test("valid payloads with generated values are accepted unchanged", () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 320 }),
        fc.string({ minLength: 1, maxLength: 1024 }),
        fc.string({ maxLength: 4096 }),
        (email, password, value) => {
          const login = IPC_CHANNELS[0];
          const loginResult = gate(login, { email, password });
          expect(loginResult).toEqual({ ok: true, data: { email, password } });
          const write = IPC_CHANNELS[5];
          const writeResult = gate(write, { key: "k", value });
          expect(writeResult).toEqual({ ok: true, data: { key: "k", value } });
        },
      ),
      propertyParameters(),
    );
  });
});
