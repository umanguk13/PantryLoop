// PL-001 task 32.2, Requirement 23.3. Builds the production web output and parses the generated ngsw.json against the
// Cache_Exclusion_List recorded in ADR-0009 (docs/architecture/adr/0009-frontend-state-i18n-pwa-caching.md):
//   1. no `dataGroups` entry,
//   2. no asset or navigation pattern matching `/api/`,
//   3. nothing that would match a `Cache-Control: no-store` response (disclosure responses, ADR-0002),
//   4. nothing that would match an authenticated response (internal and private endpoints).
// Slow (one Angular build), so it is a separate script:
//   pnpm test:web-ngsw-config
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
let base;
let ngsw;

// Paths that must never be cached or treated as an app navigation. `/api/` (Gateway), `/internal/` (private network),
// and the disclosure and location-access endpoints, whose responses are `no-store` (ADR-0002).
const FORBIDDEN_PATHS = [
  "/api/v1/donations",
  "/api/v1/reservations/123",
  "/internal/v1/anything",
  "/api/v1/reservations/123/disclosure",
  "/api/v1/location-access/grants/abc",
  "/disclosure",
  "/x/location-access",
];
const FORBIDDEN_TEXT = [
  /\/api\b/i,
  /\/internal\b/i,
  /disclosure/i,
  /location-?access/i,
];

// Same semantics as @angular/service-worker: a URL matches a pattern list when a positive entry matches
// and no negative entry matches.
const allowed = (rules, url) =>
  rules.some((r) => r.positive && new RegExp(r.regex).test(url)) &&
  !rules.some((r) => !r.positive && new RegExp(r.regex).test(url));

before(() => {
  base = mkdtempSync(join(tmpdir(), "web-ngsw-"));
  const out = join(base, "production");
  const r = spawnSync(
    "pnpm",
    [
      "exec",
      "nx",
      "build",
      "web",
      "-c",
      "production",
      `--outputPath=${out}`,
      "--skip-nx-cache",
    ],
    { cwd: root, encoding: "utf8", shell: true },
  );
  assert.equal(
    r.status,
    0,
    `production build failed:\n${r.stdout}\n${r.stderr}`,
  );
  ngsw = JSON.parse(readFileSync(join(out, "browser", "ngsw.json"), "utf8"));
});
after(() => rmSync(base, { recursive: true, force: true }));

describe(
  "generated ngsw.json against the Cache_Exclusion_List (ADR-0009)",
  { timeout: 900_000 },
  () => {
    it("is generated, and caches only shell and static asset groups", () => {
      assert.ok(Array.isArray(ngsw.assetGroups) && ngsw.assetGroups.length > 0);
      assert.deepEqual(ngsw.assetGroups.map((g) => g.name).sort(), [
        "app-shell",
        "static-assets",
      ]);
    });

    it("defines no dataGroups", () => {
      assert.ok(
        ngsw.dataGroups === undefined || ngsw.dataGroups.length === 0,
        `dataGroups present: ${JSON.stringify(ngsw.dataGroups)}`,
      );
    });

    it("no cached URL or asset pattern matches /api/, internal, disclosure or location-access paths", () => {
      for (const g of ngsw.assetGroups) {
        for (const url of g.urls) {
          for (const re of FORBIDDEN_TEXT) {
            assert.equal(re.test(url), false, `${g.name} caches ${url}`);
          }
        }
        for (const pattern of g.patterns ?? []) {
          for (const path of FORBIDDEN_PATHS) {
            assert.equal(
              new RegExp(pattern).test(path),
              false,
              `${g.name} pattern ${pattern} matches ${path}`,
            );
          }
        }
      }
    });

    it("navigation URLs exclude /api/, internal, disclosure and location-access paths", () => {
      assert.ok(
        Array.isArray(ngsw.navigationUrls) && ngsw.navigationUrls.length > 0,
      );
      for (const path of FORBIDDEN_PATHS) {
        assert.equal(
          allowed(ngsw.navigationUrls, path),
          false,
          `${path} is a navigation URL`,
        );
      }
      // Positive control: an ordinary app route is still a navigation URL.
      assert.equal(allowed(ngsw.navigationUrls, "/donations/list"), true);
    });

    it("every pattern in the source config is within the exclusion rules", () => {
      const config = JSON.parse(
        readFileSync(join(root, "apps/frontend/web/ngsw-config.json"), "utf8"),
      );
      assert.equal(config.dataGroups, undefined);
      const required = [
        "!/api/**",
        "!/internal/**",
        "!/**/*disclosure*",
        "!/**/*location-access*",
      ];
      for (const g of config.assetGroups) {
        for (const rule of required) {
          assert.ok(
            g.resources.files.includes(rule),
            `${g.name} lacks ${rule}`,
          );
        }
        assert.equal(
          g.resources.urls,
          undefined,
          `${g.name} caches external URLs`,
        );
      }
      for (const rule of required)
        assert.ok(
          config.navigationUrls.includes(rule),
          `navigationUrls lacks ${rule}`,
        );
    });
  },
);
