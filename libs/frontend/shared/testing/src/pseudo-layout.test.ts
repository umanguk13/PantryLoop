import { afterEach, expect, test } from "vitest";
import {
  assertNoClippingOrOverlap,
  expectNoClippingUnderPseudoLocale,
  findClipping,
  findOverlaps,
  findTruncationRisks,
  hasLayout,
  renderUnderPseudoLocale,
} from "./index.ts";

// Validates: Requirements 13.9
// jsdom does no layout, so measurements are supplied by stubbing the properties the helper
// reads. These tests check the helper's decision logic, not a real browser layout.

afterEach(() => {
  document.body.innerHTML = "";
});

function stub(el: Element, values: Record<string, number>): void {
  for (const [key, value] of Object.entries(values)) {
    Object.defineProperty(el, key, { configurable: true, value });
  }
}

function box(
  left: number,
  top: number,
  width: number,
  height: number,
): DOMRect {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  };
}

test("reports horizontal clipping on a box that hides overflow", () => {
  const host = document.createElement("div");
  host.innerHTML = '<span style="overflow:hidden">[Ţéẋţ~~~~]</span>';
  document.body.appendChild(host);
  const span = host.querySelector("span") as HTMLElement;
  stub(span, { scrollWidth: 120, clientWidth: 80 });
  const found = findClipping(host);
  expect(found).toHaveLength(1);
  expect(found[0]?.kind).toBe("clipped-horizontal");
  expect(() => assertNoClippingOrOverlap(host)).toThrow(/clipped-horizontal/);
});

test("ignores a scrollable box and a box that fits", () => {
  const host = document.createElement("div");
  host.innerHTML =
    '<p style="overflow:auto">a</p><p style="overflow:hidden">b</p>';
  document.body.appendChild(host);
  const [scroll, fits] = Array.from(host.querySelectorAll("p"));
  stub(scroll as Element, { scrollWidth: 500, clientWidth: 50 });
  stub(fits as Element, { scrollWidth: 50, clientWidth: 50 });
  expect(findClipping(host)).toEqual([]);
});

test("reports intersecting siblings but not absolute ones or touching edges", () => {
  const host = document.createElement("div");
  host.innerHTML =
    '<a id="a">a</a><b id="b">b</b><i id="c">c</i><u id="d" style="position:absolute">d</u>';
  document.body.appendChild(host);
  const [a, b, c, d] = ["a", "b", "c", "d"].map(
    (id) => host.querySelector(`#${id}`) as Element,
  );
  a!.getBoundingClientRect = () => box(0, 0, 100, 20);
  b!.getBoundingClientRect = () => box(60, 0, 100, 20);
  c!.getBoundingClientRect = () => box(160, 0, 50, 20);
  d!.getBoundingClientRect = () => box(0, 0, 500, 500);
  const found = findOverlaps(host);
  expect(found).toHaveLength(1);
  expect(found[0]?.path).toContain("#a");
  expect(found[0]?.path).toContain("#b");
});

test("flags text in a no-wrap box that hides overflow, which jsdom can detect", () => {
  const host = document.createElement("div");
  host.innerHTML =
    '<span style="overflow:hidden;white-space:nowrap;text-overflow:ellipsis">Label</span><span>Fine</span>';
  document.body.appendChild(host);
  const found = findTruncationRisks(host);
  expect(found).toHaveLength(1);
  expect(found[0]?.detail).toContain("white-space: nowrap");
});

test("renderUnderPseudoLocale mounts into a fixed-width host and reports that jsdom is unmeasured", async () => {
  const result = await renderUnderPseudoLocale((host) => {
    host.innerHTML = "<p>[Ţéẋţ~~]</p>";
  });
  expect(result.host.style.width).toBe("320px");
  expect(result.host.lang).toBe("en-XA");
  expect(result.measured).toBe(false);
  expect(hasLayout(result.host)).toBe(false);
  expect(result.violations).toEqual([]);
  result.dispose();
  expect(document.body.contains(result.host)).toBe(false);
});

test("expectNoClippingUnderPseudoLocale throws for a violating component and cleans up", async () => {
  await expect(
    expectNoClippingUnderPseudoLocale((host) => {
      host.innerHTML =
        '<span style="overflow:hidden;white-space:nowrap">[Ţéẋţ~~]</span>';
    }),
  ).rejects.toThrow(/truncation-risk/);
  expect(document.body.children).toHaveLength(0);
});
