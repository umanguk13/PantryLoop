import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { AppError, createLogger } from "@pantryloop/backend-common";
import {
  FakeSupabaseAuthClient,
  HttpSupabaseAuthClient,
} from "../src/auth/supabase-auth-client.ts";

interface Seen {
  url: string;
  headers: IncomingMessage["headers"];
  body: string;
}

async function withServer(
  handler: (req: IncomingMessage, res: ServerResponse, seen: Seen) => void,
  run: (url: string, seen: Seen[]) => Promise<void>,
): Promise<void> {
  const seen: Seen[] = [];
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const entry = {
        url: req.url ?? "",
        headers: req.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      };
      seen.push(entry);
      handler(req, res, entry);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  try {
    await run(`http://127.0.0.1:${port}`, seen);
  } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
}

const json = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

const tokenBody = {
  access_token: "acc-1",
  refresh_token: "ref-1",
  token_type: "bearer",
  expires_in: 3600,
  expires_at: 1900000000,
  user: { id: "u1", email: "secret@example.org" },
};

const code = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    assert.ok(e instanceof AppError);
    return { status: e.status, code: e.code };
  }
  assert.fail("expected rejection");
};

test("signIn posts the password grant with the anon key and returns only session fields", async () => {
  process.env["SUPABASE_SERVICE_ROLE_KEY"] = "service-role-secret";
  try {
    await withServer(
      (_q, res) => json(res, 200, tokenBody),
      async (url, seen) => {
        const client = new HttpSupabaseAuthClient({
          supabaseUrl: `${url}/`,
          anonKey: "anon-key",
        });
        const session = await client.signIn("a@b.c", "pw");
        assert.deepEqual(session, {
          accessToken: "acc-1",
          expiresAt: new Date(1900000000 * 1000).toISOString(),
          refreshToken: "ref-1",
        });
        assert.equal(seen[0]?.url, "/auth/v1/token?grant_type=password");
        assert.equal(seen[0]?.headers["apikey"], "anon-key");
        assert.deepEqual(JSON.parse(seen[0]?.body ?? ""), {
          email: "a@b.c",
          password: "pw",
        });
        const sent = JSON.stringify(seen[0]);
        assert.ok(!sent.includes("service-role-secret"));
      },
    );
  } finally {
    delete process.env["SUPABASE_SERVICE_ROLE_KEY"];
  }
});

test("expiresAt falls back to now + expires_in", async () => {
  await withServer(
    (_q, res) => json(res, 200, { ...tokenBody, expires_at: undefined }),
    async (url) => {
      const client = new HttpSupabaseAuthClient({
        supabaseUrl: url,
        anonKey: "k",
        now: () => new Date("2030-01-01T00:00:00.000Z"),
      });
      const s = await client.signIn("a@b.c", "pw");
      assert.equal(s.expiresAt, "2030-01-01T01:00:00.000Z");
    },
  );
});

test("refresh uses the refresh_token grant", async () => {
  await withServer(
    (_q, res) => json(res, 200, tokenBody),
    async (url, seen) => {
      const client = new HttpSupabaseAuthClient({
        supabaseUrl: url,
        anonKey: "k",
      });
      await client.refresh("old-ref");
      assert.equal(seen[0]?.url, "/auth/v1/token?grant_type=refresh_token");
      assert.deepEqual(JSON.parse(seen[0]?.body ?? ""), {
        refresh_token: "old-ref",
      });
    },
  );
});

test("signOut posts to logout with the bearer token and anon key", async () => {
  await withServer(
    (_q, res) => {
      res.writeHead(204);
      res.end();
    },
    async (url, seen) => {
      const client = new HttpSupabaseAuthClient({
        supabaseUrl: url,
        anonKey: "anon-key",
      });
      await client.signOut("acc-9");
      assert.equal(seen[0]?.url, "/auth/v1/logout");
      assert.equal(seen[0]?.headers["authorization"], "Bearer acc-9");
      assert.equal(seen[0]?.headers["apikey"], "anon-key");
    },
  );
});

test("provider 4xx maps to UNAUTHENTICATED 401", async () => {
  await withServer(
    (_q, res) => json(res, 400, { error: "invalid_grant" }),
    async (url) => {
      const client = new HttpSupabaseAuthClient({
        supabaseUrl: url,
        anonKey: "k",
      });
      assert.deepEqual(await code(client.signIn("a@b.c", "bad")), {
        status: 401,
        code: "UNAUTHENTICATED",
      });
      assert.deepEqual(await code(client.refresh("x")), {
        status: 401,
        code: "UNAUTHENTICATED",
      });
      assert.deepEqual(await code(client.signOut("x")), {
        status: 401,
        code: "UNAUTHENTICATED",
      });
    },
  );
});

test("provider 5xx and malformed success bodies map to AUTH_PROVIDER_UNAVAILABLE 503", async () => {
  await withServer(
    (_q, res) => json(res, 502, { msg: "upstream" }),
    async (url) => {
      const client = new HttpSupabaseAuthClient({
        supabaseUrl: url,
        anonKey: "k",
      });
      assert.deepEqual(await code(client.signIn("a@b.c", "pw")), {
        status: 503,
        code: "AUTH_PROVIDER_UNAVAILABLE",
      });
    },
  );
  await withServer(
    (_q, res) => json(res, 200, { nope: true }),
    async (url) => {
      const client = new HttpSupabaseAuthClient({
        supabaseUrl: url,
        anonKey: "k",
      });
      assert.equal((await code(client.refresh("x")))?.status, 503);
    },
  );
});

test("network failure and timeout map to AUTH_PROVIDER_UNAVAILABLE 503", async () => {
  const dead = new HttpSupabaseAuthClient({
    supabaseUrl: "http://127.0.0.1:1",
    anonKey: "k",
  });
  assert.equal((await code(dead.signIn("a@b.c", "pw")))?.status, 503);

  await withServer(
    () => {
      /* never answers */
    },
    async (url) => {
      const slow = new HttpSupabaseAuthClient({
        supabaseUrl: url,
        anonKey: "k",
        timeoutMs: 50,
      });
      assert.deepEqual(await code(slow.signIn("a@b.c", "pw")), {
        status: 503,
        code: "AUTH_PROVIDER_UNAVAILABLE",
      });
    },
  );
});

test("no request or response body, credential or token reaches a log line", async () => {
  const lines: string[] = [];
  const logger = createLogger({
    service: "t",
    level: "debug",
    write: (l) => lines.push(l),
  });
  await withServer(
    (_q, res, seen) =>
      seen.url.includes("password")
        ? json(res, 500, { msg: "leak-response-body secret@example.org" })
        : json(res, 400, { msg: "leak-response-body" }),
    async (url) => {
      const client = new HttpSupabaseAuthClient({
        supabaseUrl: url,
        anonKey: "anon-key",
        logger,
      });
      await code(client.signIn("secret@example.org", "hunter2"));
      await code(client.refresh("refresh-secret"));
      await code(client.signOut("access-secret"));
    },
  );
  const dead = new HttpSupabaseAuthClient({
    supabaseUrl: "http://127.0.0.1:1",
    anonKey: "anon-key",
    logger,
  });
  await code(dead.signIn("secret@example.org", "hunter2"));
  const all = lines.join("\n");
  assert.ok(lines.length > 0);
  for (const s of [
    "hunter2",
    "secret@example.org",
    "refresh-secret",
    "access-secret",
    "leak-response-body",
    "anon-key",
  ]) {
    assert.ok(!all.includes(s), `log leaked ${s}`);
  }
});

test("the client source never references the service-role key", () => {
  const src = readFileSync(
    new URL("../src/auth/supabase-auth-client.ts", import.meta.url),
    "utf8",
  );
  assert.ok(!/service[_-]?role/i.test(src));
  assert.ok(!src.includes("process.env"));
});

test("fake client signs in, rotates refresh tokens and rejects reuse", async () => {
  const fake = new FakeSupabaseAuthClient({ users: { "a@b.c": "pw" } });
  assert.equal((await code(fake.signIn("a@b.c", "no")))?.status, 401);
  const s1 = await fake.signIn("a@b.c", "pw");
  const s2 = await fake.refresh(s1.refreshToken);
  assert.notEqual(s2.refreshToken, s1.refreshToken);
  assert.equal((await code(fake.refresh(s1.refreshToken)))?.status, 401);
  await fake.signOut(s2.accessToken);
  assert.deepEqual(fake.signedOut, [s2.accessToken]);
  fake.unavailable = true;
  assert.equal((await code(fake.signIn("a@b.c", "pw")))?.status, 503);
});
