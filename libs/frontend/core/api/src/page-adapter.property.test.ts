// Feature: pl-001-frontend-foundation, Property 5: Pagination normalization preserves identity and order
// **Validates: Requirements 21.1**
import { assertProperty, fc } from "@pantryloop/frontend-test-tools/property";
import { expect, test } from "vitest";
import { toPage, type WirePage } from "./page-adapter.ts";

const itemArb = fc.record({
  id: fc.uuid(),
  n: fc.integer(),
  label: fc.string(),
});

const cursorArb = fc.oneof(
  fc.constant(undefined),
  fc.constant(null),
  fc.constant(""),
  fc.string({ minLength: 1 }),
  fc.string(),
);

test("Feature: pl-001-frontend-foundation, Property 5: pagination normalization preserves identity and order", () => {
  assertProperty(
    fc.property(
      fc.array(itemArb, { maxLength: 50 }),
      cursorArb,
      (items, nextCursor) => {
        const wire: WirePage<(typeof items)[number]> = { items, nextCursor };
        const page = toPage(wire);

        expect(page.items).toHaveLength(items.length);
        page.items.forEach((item, index) => expect(item).toBe(items[index]));

        const more = typeof nextCursor === "string" && nextCursor.length > 0;
        expect(page.hasNext).toBe(more);
        if (more) expect(page.nextCursor).toBe(nextCursor);
        else expect(page.nextCursor).toBeUndefined();
      },
    ),
  );
});
