import { expect, test } from "vitest";
import { safeInternalLink } from "./safe-internal-link.ts";

test.each([
  "/donations",
  "/marketplace",
  "/reservations",
  "/fulfillment",
  "/delivery-operations",
  "/organizations",
  "/organizations/profile",
  "/organizations/members",
  "/organizations/verification",
  "/organizations/review",
])("accepts known internal feature paths: %s", (link) => {
  expect(safeInternalLink(link)).toBe(link);
});

test.each([
  "https://outside.example/",
  "//outside.example/",
  "/donations?email=private@example.test",
  "/donations#fragment",
  "/donations/../admin",
  "/donations/33333333-3333-4333-8333-333333333333",
  "/marketplace/33333333-3333-4333-8333-333333333333",
  "/reservations/33333333-3333-4333-8333-333333333333",
  "/fulfillment/33333333-3333-4333-8333-333333333333",
  "/organizations/11111111-1111-4111-8111-111111111111",
  "/unknown",
  "/donations/not-an-id",
  "/donations/%2f%2fevil",
  "/donations\\..\\admin",
])("rejects unsafe or unknown paths: %s", (link) => {
  expect(safeInternalLink(link)).toBeNull();
});
