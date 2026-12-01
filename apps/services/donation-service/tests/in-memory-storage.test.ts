import assert from "node:assert/strict";
import { test } from "node:test";
import { StorageUnavailableError } from "../src/modules/donation/infrastructure/storage/image-storage.ts";
import { InMemoryImageStorage } from "../src/modules/donation/infrastructure/storage/in-memory-storage.ts";

const KEY = "donations/0a1b2c/opaque-key";

test("putObject stores a copy of the bytes with the content type", async () => {
  const storage = new InMemoryImageStorage();
  const bytes = Buffer.from([1, 2, 3]);
  await storage.putObject(KEY, bytes, "image/jpeg");
  bytes[0] = 9;
  assert.deepEqual(storage.read(KEY)?.bytes, Buffer.from([1, 2, 3]));
  assert.equal(storage.read(KEY)?.contentType, "image/jpeg");
});

test("deleteObject removes the object and is idempotent", async () => {
  const storage = new InMemoryImageStorage();
  await storage.putObject(KEY, Buffer.from("x"), "image/png");
  await storage.deleteObject(KEY);
  await storage.deleteObject(KEY);
  assert.equal(storage.has(KEY), false);
  assert.equal(storage.size, 0);
});

test("getSignedUrl returns a URL embedding the TTL for a stored object", async () => {
  const storage = new InMemoryImageStorage();
  await storage.putObject(KEY, Buffer.from("x"), "image/png");
  const url = await storage.getSignedUrl(KEY, 120);
  assert.match(url, /ttl=120/);
});

test("getSignedUrl fails for a missing object and for an invalid TTL", async () => {
  const storage = new InMemoryImageStorage();
  await assert.rejects(storage.getSignedUrl(KEY, 60), StorageUnavailableError);
  await storage.putObject(KEY, Buffer.from("x"), "image/png");
  for (const ttl of [0, -1, 1.5, Number.NaN]) {
    await assert.rejects(storage.getSignedUrl(KEY, ttl), RangeError);
  }
});

test("invalid keys are rejected", async () => {
  const storage = new InMemoryImageStorage();
  for (const key of ["", "/abs", "a/../b", "a//b"]) {
    await assert.rejects(
      storage.putObject(key, Buffer.from("x"), "image/png"),
      RangeError,
    );
  }
});

test("outage mode raises StorageUnavailableError without leaking the key (FS-020)", async () => {
  const storage = new InMemoryImageStorage();
  await storage.putObject(KEY, Buffer.from("x"), "image/png");
  storage.setUnavailable(true);
  const error = await storage
    .putObject("other/key", Buffer.from("y"), "image/png")
    .catch((e: unknown) => e);
  assert.ok(error instanceof StorageUnavailableError);
  assert.ok(!(error as Error).message.includes("other/key"));
  await assert.rejects(storage.deleteObject(KEY), StorageUnavailableError);
  await assert.rejects(storage.getSignedUrl(KEY, 60), StorageUnavailableError);
  assert.equal(storage.has("other/key"), false);
  storage.setUnavailable(false);
  await storage.putObject("other/key", Buffer.from("y"), "image/png");
  assert.equal(storage.has("other/key"), true);
});
