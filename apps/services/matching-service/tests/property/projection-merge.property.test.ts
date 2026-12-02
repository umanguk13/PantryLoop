// Feature: pl-006-marketplace-matching, Property 5: Projection merge is monotonic in aggregate version
//
// **Validates: Requirements FR-003, FR-004**
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import { mergeIfNewer } from "../../src/modules/matching/domain/projection-merge.ts";

interface Row {
  readonly aggregateVersion: number;
  readonly tag: number;
}

const rows = fc.array(
  fc.record({
    aggregateVersion: fc.integer({ min: 0, max: 20 }),
    tag: fc.integer(),
  }),
  { minLength: 1, maxLength: 30 },
);

test("Property 5: folding any sequence ends at the maximum version; stale or equal events change nothing", () => {
  fc.assert(
    fc.property(
      fc.option(
        fc.record({
          aggregateVersion: fc.integer({ min: 0, max: 20 }),
          tag: fc.integer(),
        }),
        { nil: undefined },
      ),
      rows,
      (initial, sequence) => {
        let stored: Row | undefined = initial;
        for (const incoming of sequence) {
          const before = stored;
          const merged = mergeIfNewer(before, incoming);
          if (
            before !== undefined &&
            incoming.aggregateVersion <= before.aggregateVersion
          ) {
            assert.equal(merged, before); // unchanged, same reference
          } else {
            assert.equal(merged, incoming);
          }
          stored = merged;
        }
        const versions = sequence.map((r) => r.aggregateVersion);
        if (initial !== undefined) versions.push(initial.aggregateVersion);
        assert.equal(stored?.aggregateVersion, Math.max(...versions));
      },
    ),
    { numRuns: 200 },
  );
});
