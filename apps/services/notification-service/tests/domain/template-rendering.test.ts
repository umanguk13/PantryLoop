import assert from "node:assert/strict";
import { test } from "node:test";
import {
  hasMalformedBraces,
  referencedPlaceholders,
  renderTemplate,
} from "../../src/modules/notification/domain/template-rendering.ts";

test("rendering substitutes known values deterministically", () => {
  const template = {
    titlePattern: "Reservation {reservationId} accepted",
    bodyPattern: "Donation {donationId} is reserved under {reservationId}.",
  };
  const placeholders = { reservationId: "res-1", donationId: 7 };
  const first = renderTemplate(template, placeholders);
  assert.deepEqual(first, {
    title: "Reservation res-1 accepted",
    body: "Donation 7 is reserved under res-1.",
  });
  assert.deepEqual(renderTemplate(template, placeholders), first);
});

test("a pattern without placeholders renders unchanged", () => {
  assert.deepEqual(
    renderTemplate({ titlePattern: "Hello", bodyPattern: "World" }, {}),
    { title: "Hello", body: "World" },
  );
});

test("an unsupplied placeholder is a programmer error and throws", () => {
  assert.throws(() =>
    renderTemplate({ titlePattern: "{missing}", bodyPattern: "x" }, {}),
  );
});

test("referenced placeholders are extracted in order", () => {
  assert.deepEqual(referencedPlaceholders("{a} and {b2} and {a}"), [
    "a",
    "b2",
    "a",
  ]);
  assert.deepEqual(referencedPlaceholders("no placeholders"), []);
});

test("malformed braces are detected", () => {
  assert.equal(hasMalformedBraces("{ok}"), false);
  assert.equal(hasMalformedBraces("{not closed"), true);
  assert.equal(hasMalformedBraces("not opened}"), true);
  assert.equal(hasMalformedBraces("{1digitstart}"), true);
});
