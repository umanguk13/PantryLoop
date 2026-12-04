import assert from "node:assert/strict";
import { test } from "node:test";
import {
  StorageObjectNotFoundError,
  VERIFICATION_DOCUMENTS_BUCKET as B,
} from "../src/modules/organization/infrastructure/storage/document-storage.ts";
import { InMemoryDocumentStorage } from "../src/modules/organization/infrastructure/storage/in-memory-storage.ts";

test("upload stores a copy of the bytes and content type", async () => {
  const s = new InMemoryDocumentStorage();
  const bytes = Buffer.from([1, 2, 3]);
  await s.upload(B, "org/case/doc.pdf", bytes, "application/pdf");
  bytes[0] = 9;
  assert.deepEqual([...s.get(B, "org/case/doc.pdf")!.bytes], [1, 2, 3]);
  assert.equal(s.get(B, "org/case/doc.pdf")!.contentType, "application/pdf");
});

test("signed URL is issued for existing objects only and carries the ttl", async () => {
  const s = new InMemoryDocumentStorage();
  await assert.rejects(
    s.createSignedUrl(B, "a/b", 60),
    StorageObjectNotFoundError,
  );
  await s.upload(B, "a/b", Buffer.from("x"), "image/png");
  const url = await s.createSignedUrl(B, "a/b", 60);
  assert.match(url, /expiresIn=60/);
  assert.notEqual(url, await s.createSignedUrl(B, "a/b", 60));
});

test("delete removes the object and is idempotent", async () => {
  const s = new InMemoryDocumentStorage();
  await s.upload(B, "a/b", Buffer.from("x"), "image/png");
  await s.delete(B, "a/b");
  await s.delete(B, "a/b");
  assert.equal(s.size, 0);
});

test("invalid keys and ttl are rejected", async () => {
  const s = new InMemoryDocumentStorage();
  for (const key of ["", "/a", "a/../b", "a//b"]) {
    await assert.rejects(s.upload(B, key, Buffer.from("x"), "image/png"));
  }
  await s.upload(B, "a/b", Buffer.from("x"), "image/png");
  await assert.rejects(s.createSignedUrl(B, "a/b", 0));
  await assert.rejects(s.createSignedUrl(B, "a/b", 1.5));
});

test("failWith simulates an outage on every operation", async () => {
  const s = new InMemoryDocumentStorage();
  s.failWith = new Error("down");
  await assert.rejects(
    s.upload(B, "a/b", Buffer.from("x"), "image/png"),
    /down/,
  );
  await assert.rejects(s.createSignedUrl(B, "a/b", 5), /down/);
  await assert.rejects(s.delete(B, "a/b"), /down/);
});
