import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { AppError } from "@pantryloop/backend-common";
import express from "express";
import { referencesInternal as proxyReferencesInternal } from "../src/middleware/downstream-proxy.ts";
import {
  normalizePath,
  pathNormalization,
  referencesInternal,
} from "../src/middleware/path-normalization.ts";

function failure(path: string): { status: number; code: string } {
  try {
    normalizePath(path);
  } catch (error) {
    assert.ok(error instanceof AppError, path);
    return { status: error.status, code: error.code };
  }
  assert.fail(`expected ${path} to be rejected`);
}

describe("normalizePath (A1.D3; R42, R43, R2)", () => {
  test("keeps ordinary /api/v1 paths unchanged, including trailing slash and case", () => {
    for (const path of [
      "/api/v1/me",
      "/api/v1/organizations/abc-123/",
      "/api/v1/Donations",
      "/health",
      "/",
    ]) {
      assert.equal(normalizePath(path), path);
    }
  });

  test("decodes unreserved characters once and upper-cases other escapes", () => {
    assert.equal(normalizePath("/api/v1/%6Deroom"), "/api/v1/meroom");
    assert.equal(normalizePath("/api/v1/a%c3%a9"), "/api/v1/a%C3%A9");
    assert.equal(normalizePath("/api/v1/a%20b"), "/api/v1/a%20b");
  });

  test("rejects dot segments, plain and encoded, with 400 BAD_REQUEST", () => {
    for (const path of [
      "/api/v1/./me",
      "/api/v1/../me",
      "/api/v1/%2e/me",
      "/api/v1/%2E%2e/me",
      "/api/v1/%252e%252e/me",
    ]) {
      assert.deepEqual(
        failure(path),
        { status: 400, code: "BAD_REQUEST" },
        path,
      );
    }
  });

  test("rejects duplicate slashes, NUL, backslash, encoded slash and bad escapes", () => {
    for (const path of [
      "/api/v1//me",
      "/api/v1/me//",
      "/api/v1/me\0",
      "/api/v1/me%00",
      "/api/v1/a\\b",
      "/api/v1/a%2Fb",
      "/api/v1/a%5cb",
      "/api/v1/a%252Fb",
      "/api/v1/a%zz",
      "/api/v1/a%2",
      "/api/v1/a%",
      "/api/v1/%ff",
      "api/v1/me",
    ]) {
      assert.deepEqual(
        failure(path),
        { status: 400, code: "BAD_REQUEST" },
        path,
      );
    }
  });

  test("answers 404 NOT_FOUND for any /api version other than v1", () => {
    for (const path of [
      "/api/v2/me",
      "/api/v10",
      "/api/v1x/me",
      "/api",
      "/api/",
      "/API/v1/me",
      "/api/%76%32/me",
    ]) {
      assert.deepEqual(failure(path), { status: 404, code: "NOT_FOUND" }, path);
    }
  });

  test("the /internal check runs first: 404 wins over 400", () => {
    for (const path of [
      "/api/v1/internal/x",
      "/api/v1/../internal/v1/x",
      "/api/v1//internal",
      "/api/v1/%2e%2e/internal",
      "/api/v1/%2Finternal",
      "/api/v1/%252Finternal",
      "/api/v1/%69nternal",
      "/api/v1/\\internal",
      "/api/v2/internal",
    ]) {
      assert.deepEqual(failure(path), { status: 404, code: "NOT_FOUND" }, path);
    }
  });

  test("there is one referencesInternal implementation", () => {
    assert.equal(proxyReferencesInternal, referencesInternal);
  });
});

describe("pathNormalization middleware", () => {
  async function withApp<T>(run: (base: string) => Promise<T>): Promise<T> {
    const app = express();
    app.use(pathNormalization());
    app.use((req, res) => {
      res.json({ url: req.url, original: req.originalUrl, path: req.path });
    });
    // Express identifies an error handler by its four-argument arity.
    app.use(
      (
        err: unknown,
        _req: express.Request,
        res: express.Response,
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        _next: express.NextFunction,
      ) => {
        const e = err as AppError;
        res.status(e.status).json({ code: e.code });
      },
    );
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const address = server.address();
    assert.ok(address !== null && typeof address === "object");
    try {
      return await run(`http://127.0.0.1:${address.port}`);
    } finally {
      server.close();
    }
  }

  test("rewrites the request to the normalized path and keeps the query", async () => {
    await withApp(async (base) => {
      const res = await fetch(`${base}/api/v1/%6De?x=%2e%2e&y=1`);
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), {
        url: "/api/v1/me?x=%2e%2e&y=1",
        original: "/api/v1/me?x=%2e%2e&y=1",
        path: "/api/v1/me",
      });
    });
  });

  test("rejects bad paths with the mapped status and code", async () => {
    await withApp(async (base) => {
      const bad = await fetch(`${base}/api/v1/a%2fb`);
      assert.equal(bad.status, 400);
      assert.deepEqual(await bad.json(), { code: "BAD_REQUEST" });
      const version = await fetch(`${base}/api/v2/me`);
      assert.equal(version.status, 404);
      const internal = await fetch(`${base}/api/v1/%2e%2e/internal`);
      assert.equal(internal.status, 404);
    });
  });
});
