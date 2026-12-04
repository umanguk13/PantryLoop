import { describe, expect, it } from "vitest";
import { nextPageQuery, pageQuery, toPage } from "./page-adapter.ts";

describe("toPage", () => {
  it("keeps items in order and sets hasNext when nextCursor is present", () => {
    const page = toPage({ items: [3, 1, 2], nextCursor: "abc" });
    expect(page).toEqual({
      items: [3, 1, 2],
      nextCursor: "abc",
      hasNext: true,
    });
  });

  it("reports no next page when nextCursor is missing, null or empty", () => {
    for (const nextCursor of [undefined, null, ""]) {
      const page = toPage({ items: ["a"], nextCursor });
      expect(page.hasNext).toBe(false);
      expect("nextCursor" in page).toBe(false);
    }
  });

  it("handles an empty item list", () => {
    expect(toPage({ items: [] })).toEqual({ items: [], hasNext: false });
  });

  it("does not alias the wire array", () => {
    const items = [1];
    expect(toPage({ items }).items).not.toBe(items);
  });
});

describe("pageQuery", () => {
  it("emits only limit and cursor", () => {
    expect(pageQuery({ limit: 20, cursor: "c1" })).toEqual({
      limit: 20,
      cursor: "c1",
    });
    expect(pageQuery({})).toEqual({});
    expect(pageQuery({ cursor: "" })).toEqual({});
  });

  it("rejects an invalid limit", () => {
    for (const limit of [0, -1, 1.5, Number.NaN]) {
      expect(() => pageQuery({ limit })).toThrow(RangeError);
    }
  });
});

describe("nextPageQuery", () => {
  it("builds the cursor query for the next page", () => {
    const page = toPage({ items: [1], nextCursor: "n2" });
    expect(nextPageQuery(page)).toEqual({ cursor: "n2" });
    expect(nextPageQuery(page, 10)).toEqual({ limit: 10, cursor: "n2" });
  });

  it("returns undefined on the last page", () => {
    expect(nextPageQuery(toPage({ items: [1] }))).toBeUndefined();
  });
});
