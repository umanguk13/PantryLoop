// PL-001 task 44.5: frontend CI jobs use only throwaway configuration and read no repository secret.
// Run with: node --test tools/scripts/ci-no-secrets.test.mjs  (or `pnpm test:ci-no-secrets`)
// Requirements 34.4, NFR-6. Parses the workflows (comments are dropped by the YAML parser).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const load = (file) =>
  parse(readFileSync(join(root, ".github", "workflows", file), "utf8"));

const ci = load("ci.yml");
const desktop = load("desktop-unpacked.yml");

// [workflow file, parsed workflow, frontend job ids]
const FRONTEND = [
  [
    "ci.yml",
    ci,
    ["frontend-platform", "frontend-changes", "e2e", "lighthouse"],
  ],
  ["desktop-unpacked.yml", desktop, ["package"]],
];

// Env values that are fixed, non-secret test configuration.
const THROWAWAY_ENV = {
  NX_NO_CLOUD: "true",
  CI: "true",
  PL_PLAYWRIGHT_CHANNEL: "",
  CSC_IDENTITY_AUTO_DISCOVERY: "false",
};
// Env names that may take a GitHub context expression (public event data, not secrets).
const EXPRESSION_ENV = {
  BASE_SHA: "${{ github.event.pull_request.base.sha }}",
  HEAD_SHA: "${{ github.event.pull_request.head.sha }}",
};
// Matches `${{ secrets.X }}`, `secrets[...]`, `vars.X`, github.token and GITHUB_TOKEN, but not
// script names such as `test:ci-no-secrets`.
const FORBIDDEN_EXPR =
  /(?<![\w-])(secrets|vars)\s*(\.|\[)|\$\{\{\s*(secrets|vars)\b|github\.token|GITHUB_TOKEN|\bid-token\b/i;
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])$/;

const strings = (node, out = []) => {
  if (typeof node === "string") out.push(node);
  else if (Array.isArray(node)) node.forEach((n) => strings(n, out));
  else if (node && typeof node === "object")
    for (const [k, v] of Object.entries(node)) {
      out.push(k);
      strings(v, out);
    }
  return out;
};

const envBlocks = (wf, jobId) => [
  wf.env ?? {},
  wf.jobs[jobId].env ?? {},
  ...(wf.jobs[jobId].steps ?? []).map((s) => s.env ?? {}),
];

test("no workflow reads a repository secret or variable", () => {
  for (const [file, wf] of [
    ["ci.yml", ci],
    ["desktop-unpacked.yml", desktop],
  ]) {
    for (const s of strings(wf)) {
      assert.doesNotMatch(
        s,
        FORBIDDEN_EXPR,
        `${file}: forbidden reference in "${s}"`,
      );
    }
  }
});

test("workflow permissions are read-only", () => {
  for (const [file, wf] of FRONTEND) {
    assert.deepEqual(
      wf.permissions,
      { contents: "read" },
      `${file}: permissions`,
    );
    for (const id of Object.keys(wf.jobs)) {
      const p = wf.jobs[id].permissions;
      assert.ok(
        !p ||
          p === "read-all" ||
          Object.values(p).every((v) => v === "read" || v === "none"),
        `${file}:${id}`,
      );
    }
  }
});

test("frontend jobs exist", () => {
  for (const [file, wf, ids] of FRONTEND) {
    for (const id of ids) assert.ok(wf.jobs[id], `${file}: missing job ${id}`);
  }
});

test("frontend jobs set only throwaway env", () => {
  for (const [file, wf, ids] of FRONTEND) {
    for (const id of ids) {
      for (const block of envBlocks(wf, id)) {
        for (const [name, value] of Object.entries(block)) {
          const v = String(value);
          if (name in THROWAWAY_ENV) {
            assert.equal(v, THROWAWAY_ENV[name], `${file}:${id}: ${name}`);
          } else if (name in EXPRESSION_ENV) {
            assert.equal(v, EXPRESSION_ENV[name], `${file}:${id}: ${name}`);
          } else {
            assert.fail(
              `${file}:${id}: env ${name} is not on the throwaway allowlist`,
            );
          }
        }
      }
    }
  }
});

test("frontend jobs pass no token input and reference no real endpoint", () => {
  for (const [file, wf, ids] of FRONTEND) {
    for (const id of ids) {
      for (const step of wf.jobs[id].steps ?? []) {
        for (const key of Object.keys(step.with ?? {})) {
          assert.doesNotMatch(
            key,
            /token|password|key|secret/i,
            `${file}:${id}: with.${key}`,
          );
        }
      }
      for (const s of strings(wf.jobs[id])) {
        for (const m of s.matchAll(/https?:\/\/([^/\s:@'"]+)/g)) {
          assert.match(
            m[1],
            LOCAL_HOST,
            `${file}:${id}: non-local endpoint ${m[0]}`,
          );
        }
        assert.doesNotMatch(
          s,
          /\b(AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{20,}|sk_live_|service[_-]?role)/i,
          `${file}:${id}`,
        );
      }
    }
  }
});

test("frontend jobs only use actions without credential inputs", () => {
  const allowed =
    /^(actions\/(checkout|setup-node|upload-artifact)|pnpm\/action-setup)@v\d+$/;
  for (const [file, wf, ids] of FRONTEND) {
    for (const id of ids) {
      for (const step of wf.jobs[id].steps ?? []) {
        if (step.uses)
          assert.match(step.uses, allowed, `${file}:${id}: ${step.uses}`);
      }
    }
  }
});
