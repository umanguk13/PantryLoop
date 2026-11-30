/**
 * Property test for client address derivation (PL-002 task 22.2, Amendment A1).
 *
 * Property 27: Client address derivation ignores spoofed entries. Validates R50.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Request, Response } from "express";
import fc from "fast-check";
import {
  callerKeyOf,
  deriveClientAddress,
} from "../src/middleware/rate-limit.ts";

const NUM_RUNS = 100;

/** One X-Forwarded-For entry: non-empty, no commas or whitespace. */
const entry = fc.stringMatching(/^[0-9a-fA-F:.]{1,20}$/);
const entries = fc.array(entry, { minLength: 0, maxLength: 8 });
const hops = fc.integer({ min: 1, max: 6 });
const connection = fc.stringMatching(/^[0-9.]{7,15}$/);

const header = (list: readonly string[]): string => list.join(", ");

function requestOf(
  remoteAddress: string,
  forwardedFor: string | undefined,
): { req: Request; res: Response } {
  const headers: Record<string, string> = {};
  if (forwardedFor !== undefined) headers["x-forwarded-for"] = forwardedFor;
  return {
    req: { headers, socket: { remoteAddress } } as unknown as Request,
    res: { locals: {} } as unknown as Response,
  };
}

describe("Property 27: client address derivation ignores spoofed entries (R50)", () => {
  it("equals the Nth entry from the right, or the connection address when fewer than N entries", () => {
    fc.assert(
      fc.property(connection, entries, hops, (conn, list, n) => {
        const expected = list.length >= n ? list[list.length - n] : conn;
        assert.equal(deriveClientAddress(conn, header(list), n), expected);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("does not depend on any entry to the left of the Nth-from-right position", () => {
    fc.assert(
      fc.property(
        connection,
        entries,
        entries,
        entries,
        hops,
        (conn, spoofedA, spoofedB, trusted, n) => {
          const tail = trusted.slice(-n);
          fc.pre(tail.length === n);
          const a = deriveClientAddress(
            conn,
            header([
              ...spoofedA,
              ...trusted.slice(0, trusted.length - n),
              ...tail,
            ]),
            n,
          );
          const b = deriveClientAddress(
            conn,
            header([
              ...spoofedB,
              ...trusted.slice(0, trusted.length - n),
              ...tail,
            ]),
            n,
          );
          assert.equal(a, b);
          assert.equal(a, tail[0]);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it("uses the connection address for zero hops whatever the header holds", () => {
    fc.assert(
      fc.property(connection, entries, (conn, list) => {
        assert.equal(deriveClientAddress(conn, header(list), 0), conn);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("callerKeyOf keys unauthenticated requests identically when only left-of-position entries change", () => {
    fc.assert(
      fc.property(
        connection,
        entries,
        entries,
        fc.array(entry, { minLength: 1, maxLength: 6 }),
        (conn, spoofedA, spoofedB, trusted) => {
          const n = trusted.length;
          const a = requestOf(conn, header([...spoofedA, ...trusted]));
          const b = requestOf(conn, header([...spoofedB, ...trusted]));
          assert.equal(
            callerKeyOf(a.req, a.res, n),
            callerKeyOf(b.req, b.res, n),
          );
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it("callerKeyOf changes when the Nth-from-right entry changes", () => {
    fc.assert(
      fc.property(connection, entry, entry, entries, (conn, x, y, right) => {
        fc.pre(x !== y);
        const n = right.length + 1;
        const a = requestOf(conn, header([x, ...right]));
        const b = requestOf(conn, header([y, ...right]));
        assert.notEqual(
          callerKeyOf(a.req, a.res, n),
          callerKeyOf(b.req, b.res, n),
        );
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
