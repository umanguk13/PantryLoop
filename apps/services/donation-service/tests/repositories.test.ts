import assert from "node:assert/strict";
import { test } from "node:test";
import { createTenantScope } from "../src/modules/donation/domain/tenant-scope.ts";
import { createRepositories } from "../src/modules/donation/infrastructure/prisma/repositories.ts";
import type { DonationTx } from "../src/modules/donation/infrastructure/prisma/tenant-guard.ts";

interface Call {
  readonly model: string;
  readonly method: string;
  readonly args: Record<string, unknown>;
}

/** Records every delegate call. `results` maps "model.method" to the value that call returns. */
function fakeTx(results: Record<string, unknown> = {}) {
  const calls: Call[] = [];
  const tx = new Proxy(
    {},
    {
      get: (_target, model: string) =>
        new Proxy(
          {},
          {
            get:
              (_t, method: string) =>
              async (args: Record<string, unknown> = {}) => {
                calls.push({ model, method, args });
                return results[`${model}.${method}`] ?? null;
              },
          },
        ),
    },
  ) as unknown as DonationTx;
  return { tx, calls };
}

const scope = createTenantScope({ organizationId: "org-A", userId: "user-1" });
const whereOf = (call: Call | undefined): Record<string, unknown> =>
  (call?.args["where"] ?? {}) as Record<string, unknown>;

test("createDraft takes owner and creator from the scope, never from the input", async () => {
  const { tx, calls } = fakeTx();
  await createRepositories(tx).donations.createDraft(scope, {
    foodName: "Rice",
  });
  const data = calls[0]?.args["data"] as Record<string, unknown>;
  assert.equal(data["donorOrganizationId"], "org-A");
  assert.equal(data["createdByUserId"], "user-1");
  assert.equal(data["listingStatus"], "DRAFT");
});

test("findById and list filter by the scope's organization", async () => {
  const { tx, calls } = fakeTx();
  const { donations } = createRepositories(tx);
  await donations.findById(scope, "d1");
  await donations.list(scope, { limit: 10 });
  assert.deepEqual(whereOf(calls[0]), {
    id: "d1",
    donorOrganizationId: "org-A",
  });
  assert.equal(whereOf(calls[1])["donorOrganizationId"], "org-A");
});

test("update is optimistic, tenant-scoped, and returns null on no match", async () => {
  const { tx, calls } = fakeTx({ "donation.updateMany": { count: 0 } });
  const result = await createRepositories(tx).donations.update(scope, "d1", 3, {
    foodName: "Dal",
  });
  assert.equal(result, null);
  assert.deepEqual(whereOf(calls[0]), {
    id: "d1",
    donorOrganizationId: "org-A",
    aggregateVersion: 3,
  });
  assert.deepEqual(
    (calls[0]?.args["data"] as Record<string, unknown>)["aggregateVersion"],
    {
      increment: 1,
    },
  );
  assert.equal(calls.length, 1);
});

test("published public read selects public columns only and requires PUBLISHED", async () => {
  const { tx, calls } = fakeTx();
  await createRepositories(tx).donations.findPublishedForPublic("d1");
  assert.equal(whereOf(calls[0])["listingStatus"], "PUBLISHED");
  const select = calls[0]?.args["select"] as Record<string, unknown>;
  for (const hidden of [
    "donorOrganizationId",
    "createdByUserId",
    "locationPrivate",
    "reservationId",
  ]) {
    assert.equal(select[hidden], undefined, hidden);
  }
  assert.equal(select["locationPublic"], true);
});

test("child writes check ownership first and write nothing for a foreign donation", async () => {
  const { tx, calls } = fakeTx({ "donation.count": 0 });
  const repos = createRepositories(tx);
  assert.equal(
    await repos.locations.upsertPrivate(scope, "foreign", {
      exactAddress: "x",
      exactLat: 1,
      exactLng: 1,
    }),
    null,
  );
  assert.equal(
    await repos.images.add(scope, "foreign", {
      storageKey: "k",
      contentType: "image/jpeg",
      sizeBytes: 1,
      position: 0,
    }),
    null,
  );
  assert.equal(
    await repos.holds.place(scope, "foreign", "ADMIN_MODERATION", null),
    null,
  );
  assert.equal(
    await repos.history.appendRevision(scope, "foreign", {
      changedFieldCodes: ["foodName"],
      donationVersion: 2,
    }),
    null,
  );
  assert.equal(
    await repos.declarations.record(scope, "foreign", "v1", 1),
    null,
  );
  assert.equal(
    await repos.provenance.upsertMany(scope, "foreign", [], new Date()),
    false,
  );
  assert.ok(calls.every((c) => c.model === "donation" && c.method === "count"));
  assert.equal(calls.length, 6);
});

test("child reads and updates are filtered through the owning donation's organization", async () => {
  const { tx, calls } = fakeTx({
    "donationImage.updateMany": { count: 1 },
    "donationHold.updateMany": { count: 1 },
  });
  const repos = createRepositories(tx);
  await repos.locations.findPrivate(scope, "d1");
  await repos.images.listActive(scope, "d1");
  await repos.holds.listActive(scope, "d1");
  await repos.history.listStatusChanges(scope, "d1");
  assert.equal(
    await repos.images.softDelete(scope, "d1", "img1", new Date()),
    true,
  );
  await repos.holds.release(scope, "d1", "ADMIN_MODERATION", new Date());
  assert.equal(calls.length, 6);
  for (const call of calls) {
    assert.deepEqual(
      whereOf(call)["donation"],
      { donorOrganizationId: "org-A" },
      call.model,
    );
  }
});

test("a granted write after a passing ownership check is bound to the scope user", async () => {
  const { tx, calls } = fakeTx({ "donation.count": 1 });
  await createRepositories(tx).images.add(scope, "d1", {
    storageKey: "k",
    contentType: "image/png",
    sizeBytes: 5,
    position: 0,
  });
  const data = calls[1]?.args["data"] as Record<string, unknown>;
  assert.equal(data["uploadedByUserId"], "user-1");
  assert.equal(data["donationId"], "d1");
});
