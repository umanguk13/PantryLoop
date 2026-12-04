/**
 * Property tests for JWKS key rotation and cache hits (PL-002 task 2.4).
 *
 * Property 4: Key rotation is self-healing. Validates R6.
 * Property 5: Cache hits avoid network calls. Validates R7.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import fc from "fast-check";
import { TestAuthProvider, isAuthFailure } from "./auth-provider.ts";

const NUM_RUNS = 100;
const subject = fc.uuid();

describe("JWKS rotation and cache properties", () => {
  it("Property 4: a token signed with a newly published key verifies after at most one JWKS refresh", async () => {
    // **Validates: Requirements 6**
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 3 }),
        fc.boolean(),
        subject,
        async (rotations, retireOld, sub) => {
          const provider = await TestAuthProvider.create();

          // Warm the cache with the original key.
          const warm = await provider.issueToken({ sub });
          assert.ok(!isAuthFailure(await provider.verifyAccessToken(warm)));
          assert.equal(provider.jwksLoadCount, 1);

          // Rotate. The new kid is published but absent from the local cache.
          for (let i = 0; i < rotations; i += 1) {
            await provider.rotateKey({ retireOld });
          }
          const loadsBefore = provider.jwksLoadCount;
          const token = await provider.issueToken({ sub });
          const result = await provider.verifyAccessToken(token);

          assert.ok(!isAuthFailure(result), "token must verify after rotation");
          assert.equal(result.userId, sub);
          assert.equal(
            provider.jwksLoadCount - loadsBefore,
            1,
            "exactly one refresh",
          );

          // Healed: the new key is now cached, so no further refresh happens.
          const again = await provider.verifyAccessToken(token);
          assert.ok(!isAuthFailure(again));
          assert.equal(provider.jwksLoadCount - loadsBefore, 1);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it("Property 5: tokens with a cached, unexpired kid never trigger a JWKS fetch", async () => {
    // **Validates: Requirements 7**
    await fc.assert(
      fc.asyncProperty(
        fc.array(subject, { minLength: 1, maxLength: 10 }),
        fc.integer({ min: 0, max: 2 }),
        async (subjects, extraKeys) => {
          const provider = await TestAuthProvider.create({
            cacheTtlSeconds: 600,
          });
          // Publish several keys (old ones retained) and cache them all.
          const tokens: string[] = [];
          for (let i = 0; i < extraKeys; i += 1) {
            tokens.push(await provider.issueToken({ sub: "warm" }));
            await provider.rotateKey({ retireOld: false });
          }
          tokens.push(await provider.issueToken({ sub: "warm" }));
          for (const token of tokens) {
            assert.ok(!isAuthFailure(await provider.verifyAccessToken(token)));
          }
          const loadsBefore = provider.jwksLoadCount;

          for (const sub of subjects) {
            const token = await provider.issueToken({ sub });
            const result = await provider.verifyAccessToken(token);
            assert.ok(!isAuthFailure(result));
            assert.equal(result.userId, sub);
          }
          // Re-verify the earlier tokens as well (older cached kids).
          for (const token of tokens) {
            assert.ok(!isAuthFailure(await provider.verifyAccessToken(token)));
          }
          assert.equal(provider.jwksLoadCount, loadsBefore);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});
