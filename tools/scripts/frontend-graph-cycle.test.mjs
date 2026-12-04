// PL-001 task 4.4: the frontend portion of the Nx project graph must have no dependency cycle.
// Run with: node --test tools/scripts/frontend-graph-cycle.test.mjs  (or `pnpm test:frontend-graph`)
// Requirement 14.1.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

/**
 * Returns one cycle as an array of node names (first == last), or null when the graph is acyclic.
 * @param {Record<string, string[]>} adjacency
 */
export const findCycle = (adjacency) => {
  const WHITE = 0;
  const GREY = 1;
  const BLACK = 2;
  const color = new Map(Object.keys(adjacency).map((n) => [n, WHITE]));
  const stack = [];
  const visit = (node) => {
    color.set(node, GREY);
    stack.push(node);
    for (const next of adjacency[node] ?? []) {
      if (!color.has(next)) continue;
      if (color.get(next) === GREY)
        return [...stack.slice(stack.indexOf(next)), next];
      if (color.get(next) === WHITE) {
        const found = visit(next);
        if (found) return found;
      }
    }
    stack.pop();
    color.set(node, BLACK);
    return null;
  };
  for (const node of Object.keys(adjacency)) {
    if (color.get(node) === WHITE) {
      const found = visit(node);
      if (found) return found;
    }
  }
  return null;
};

/** Keeps projects tagged scope:frontend, excluding fixtures under tools/fixtures. */
export const frontendAdjacency = (graph) => {
  const names = Object.entries(graph.nodes)
    .filter(([, n]) => (n.data.tags ?? []).includes("scope:frontend"))
    .filter(
      ([, n]) =>
        !String(n.data.root).replace(/\\/g, "/").startsWith("tools/fixtures"),
    )
    .map(([name]) => name);
  const set = new Set(names);
  return Object.fromEntries(
    names.map((name) => [
      name,
      (graph.dependencies[name] ?? [])
        .map((d) => d.target)
        .filter((t) => set.has(t)),
    ]),
  );
};

test("cycle detector finds a synthetic cycle and accepts an acyclic graph", () => {
  const cyclic = findCycle({ a: ["b"], b: ["c"], c: ["a"], d: [] });
  assert.ok(cyclic, "synthetic cycle a -> b -> c -> a was not detected");
  assert.deepEqual(cyclic, ["a", "b", "c", "a"]);
  assert.ok(findCycle({ a: ["a"] }), "self-loop was not detected");
  assert.equal(findCycle({ a: ["b", "c"], b: ["c"], c: [] }), null);
});

test("frontend Nx project graph has no dependency cycle", () => {
  const dir = mkdtempSync(join(tmpdir(), "pl-graph-"));
  const file = join(dir, "graph.json");
  try {
    const nxBin = join(
      dirname(
        createRequire(join(root, "package.json")).resolve("nx/package.json"),
      ),
      "dist",
      "bin",
      "nx.js",
    );
    execFileSync(process.execPath, [nxBin, "graph", `--file=${file}`], {
      cwd: root,
      env: { ...process.env, NX_DAEMON: "false", NX_NO_CLOUD: "true" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const { graph } = JSON.parse(readFileSync(file, "utf8"));
    const adjacency = frontendAdjacency(graph);
    assert.ok(
      Object.keys(adjacency).length > 0,
      "no scope:frontend projects found in the Nx graph",
    );
    const cycle = findCycle(adjacency);
    assert.equal(
      cycle,
      null,
      `frontend dependency cycle: ${cycle?.join(" -> ")}`,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
