import assert from "node:assert/strict";
import { test } from "node:test";
import { mergeIfNewer } from "../../src/modules/matching/domain/projection-merge.ts";

interface Row {
  readonly aggregateVersion: number;
  readonly label: string;
}

const row = (aggregateVersion: number, label: string): Row => ({
  aggregateVersion,
  label,
});

test("no stored value: the incoming value is returned", () => {
  const incoming = row(1, "new");
  assert.equal(mergeIfNewer(undefined, incoming), incoming);
});

test("a newer incoming value replaces the stored value", () => {
  const stored = row(1, "old");
  const incoming = row(2, "new");
  assert.equal(mergeIfNewer(stored, incoming), incoming);
});

test("an older incoming value leaves the stored value unchanged", () => {
  const stored = row(3, "stored");
  assert.equal(mergeIfNewer(stored, row(2, "late")), stored);
});

test("an equal version leaves the stored value unchanged", () => {
  const stored = row(3, "stored");
  assert.equal(mergeIfNewer(stored, row(3, "duplicate")), stored);
});
