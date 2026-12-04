// Validates: Requirements 31.4
// Proves the donor/NGO fixture isolates the two sessions: separate gateways, separate fake tokens,
// separate browser storage.
import { expect, test } from "./support/multi-context.ts";

test("donor and NGO sessions share no state or token", async ({ multi }) => {
  const { donor, ngo } = multi;
  await donor.signIn();
  await ngo.signIn();

  // Separate contexts, pages and gateway instances.
  expect(donor.context).not.toBe(ngo.context);
  expect(donor.gateway).not.toBe(ngo.gateway);
  expect(donor.gateway.requests).not.toBe(ngo.gateway.requests);

  // Each gateway saw its own sign-in only.
  const sessionCalls = (s: typeof donor) =>
    s.gateway.requests.filter((r) => r.path === "/api/v1/auth/session").length;
  expect(sessionCalls(donor)).toBe(1);
  expect(sessionCalls(ngo)).toBe(1);

  // Tokens are generated in the test, distinct, and never cross over.
  expect(donor.issuedTokens.length).toBeGreaterThan(0);
  expect(ngo.issuedTokens.length).toBeGreaterThan(0);
  expect(
    donor.issuedTokens.filter((t) => ngo.issuedTokens.includes(t)),
  ).toEqual([]);
  expect(donor.presentedTokens().length).toBeGreaterThan(0);
  expect(ngo.presentedTokens().length).toBeGreaterThan(0);
  for (const t of donor.presentedTokens())
    expect(donor.issuedTokens).toContain(t);
  for (const t of ngo.presentedTokens()) expect(ngo.issuedTokens).toContain(t);
  expect(
    donor.issuedTokens.every((t) => t.startsWith("e2e-donor_admin.")),
  ).toBe(true);
  expect(ngo.issuedTokens.every((t) => t.startsWith("e2e-ngo_admin."))).toBe(
    true,
  );

  // Distinct identities with the expected roles, seen through /me.
  expect(donor.userId).not.toBe(ngo.userId);
  expect(donor.organizationId).not.toBe(ngo.organizationId);

  // Browser storage is not shared.
  /* eslint-disable no-restricted-globals -- test inspects real browser storage to prove the two sessions share nothing */
  const dump = (s: typeof donor) =>
    s.page.evaluate(() =>
      JSON.stringify({
        local: { ...localStorage },
        session: { ...sessionStorage },
      }),
    );
  /* eslint-enable no-restricted-globals */
  for (const t of ngo.issuedTokens) expect(await dump(donor)).not.toContain(t);
  for (const t of donor.issuedTokens) expect(await dump(ngo)).not.toContain(t);

  // Signing the donor out leaves the NGO session intact.
  await donor.page.getByRole("button", { name: "Sign out" }).click();
  await expect(donor.page).toHaveURL(/\/login/);
  await ngo.page.reload();
  await expect(ngo.page).not.toHaveURL(/\/login/);
  await expect(
    ngo.page.getByRole("button", { name: "Sign out" }),
  ).toBeVisible();
  expect(
    ngo.gateway.requests.some((r) => r.path === "/api/v1/auth/logout"),
  ).toBe(false);
});
