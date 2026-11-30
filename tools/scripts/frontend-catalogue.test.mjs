// PL-001 task 3.5: the frontend Library_Catalogue (design.md) must match the workspace.
// Run with: node --test tools/scripts/frontend-catalogue.test.mjs  (or `pnpm test:frontend-catalogue`)
// Requirements 1.1-1.6, 14.2, 14.6.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (p) => readFileSync(join(root, p), "utf8");
const posix = (p) => p.split("\\").join("/");

// Catalogue rows whose project is created by a later task. Tolerated only while the
// directory does not exist; once it exists it is checked like every other row.
const PENDING_ROWS = new Set(["apps/frontend/e2e"]);
// Transient directories created by other tasks' tests (for example the feature generator test).
const TRANSIENT = /^zz-tmp/;
const REQUIRED_HEADINGS = [
  "Responsibility",
  "Public API",
  "Allowed dependencies",
  "Forbidden dependencies",
  "App-specific or reusable",
  "Testing expectations",
];

// ---------- catalogue parsing ----------
const parseCatalogue = () => {
  const lines = read(".kiro/specs/pl-001-frontend-foundation/design.md").split(
    /\r?\n/,
  );
  const start = lines.findIndex((l) => /^###\s+Library Catalogue\s*$/.test(l));
  assert.ok(start >= 0, "design.md has no '### Library Catalogue' section");
  const rows = [];
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (/^#{1,3}\s/.test(line)) break;
    if (!line.startsWith("|")) continue;
    const cells = line
      .split("|")
      .slice(1, -1)
      .map((c) => c.trim());
    const project = /^`([^`]+)`$/.exec(cells[0] ?? "");
    if (!project) continue; // header and separator rows
    const ticks = (cell) =>
      [...(cell ?? "").matchAll(/`([^`]+)`/g)].map((m) => m[1]);
    const apiCell = cells[3] ?? "";
    rows.push({
      path: project[1],
      tags: ticks(cells[1]),
      apiCell,
      secondary: [...apiCell.matchAll(/secondary entry point `([\w-]+)`/g)].map(
        (m) => m[1],
      ),
      symbols: new Set(
        ticks(apiCell).filter((t) => /^[A-Za-z_$][\w$]*$/.test(t)),
      ),
    });
  }
  assert.ok(rows.length > 0, "Library Catalogue table has no rows");
  return rows;
};

// ---------- workspace discovery ----------
const findProjects = (dir, out = []) => {
  const abs = join(root, dir);
  if (!existsSync(abs)) return out;
  for (const name of readdirSync(abs)) {
    if (name === "node_modules" || name === "dist") continue;
    const rel = `${dir}/${name}`;
    const full = join(root, rel);
    if (!statSync(full).isDirectory()) continue;
    if (existsSync(join(full, "project.json"))) out.push(rel);
    findProjects(rel, out);
  }
  return out;
};
const readProject = (dir) => JSON.parse(read(`${dir}/project.json`));

const catalogue = parseCatalogue();
const rowFor = (dir) =>
  catalogue.find((r) => r.path === dir) ??
  catalogue.find(
    (r) =>
      r.path.endsWith("/*") &&
      dir.startsWith(r.path.slice(0, -1)) &&
      !dir.slice(r.path.length - 1).includes("/"),
  );
const featureRow = catalogue.find((r) => r.path === "libs/frontend/features/*");

const appProjects = findProjects("apps/frontend");
const libProjects = findProjects("libs/frontend").filter(
  (d) => !TRANSIENT.test(d.split("/").pop() ?? ""),
);
const fixtureProjects = findProjects("tools/fixtures/boundary").filter((d) =>
  /\/frontend-[^/]+(\/|$)/.test(d),
);

// ---------- export extraction (requirement 14.6) ----------
const stripComments = (s) =>
  s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
const resolveModule = (fromFile, spec) => {
  const base = resolve(dirname(fromFile), spec.replace(/\.js$/, ""));
  for (const c of [`${base}.ts`, join(base, "index.ts"), base]) {
    if (existsSync(c) && statSync(c).isFile()) return c;
  }
  return undefined;
};
const exportedNames = (file, seen = new Set()) => {
  if (seen.has(file)) return new Set();
  seen.add(file);
  const src = stripComments(readFileSync(file, "utf8"));
  const names = new Set();
  for (const m of src.matchAll(
    /export\s+(?:type\s+)?\{([^}]*)\}(?:\s*from\s*["']([^"']+)["'])?/g,
  )) {
    for (const part of (m[1] ?? "").split(",")) {
      const p = part.trim().replace(/^type\s+/, "");
      if (!p) continue;
      const as = /\bas\s+([\w$]+)$/.exec(p);
      names.add(as ? as[1] : p);
    }
  }
  for (const m of src.matchAll(
    /export\s+\*\s+(?:as\s+([\w$]+)\s+)?from\s*["']([^"']+)["']/g,
  )) {
    if (m[1]) {
      names.add(m[1]);
    } else if (m[2]?.startsWith(".")) {
      const target = resolveModule(file, m[2]);
      if (target) for (const n of exportedNames(target, seen)) names.add(n);
    }
  }
  for (const m of src.matchAll(
    /export\s+(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:const\s+enum|const|let|var|function\*?|class|interface|type|enum)\s+([\w$]+)/g,
  )) {
    names.add(m[1]);
  }
  if (/export\s+default\b/.test(src)) names.add("default");
  return names;
};

// ---------- tests ----------
test("project list under apps/frontend and libs/frontend matches the catalogue", () => {
  const found = new Set([...appProjects, ...libProjects]);
  const problems = [];
  for (const dir of found) {
    if (!rowFor(dir))
      problems.push(`project ${dir} is not in the Library Catalogue`);
  }
  for (const row of catalogue) {
    if (row.path.endsWith("/*")) continue; // pattern row, no fixed project
    if (
      !found.has(row.path) &&
      !(PENDING_ROWS.has(row.path) && !existsSync(join(root, row.path)))
    ) {
      problems.push(`catalogue row ${row.path} has no project.json`);
    }
  }
  assert.deepEqual(problems, []);
});

test("fixture projects under tools/fixtures/boundary/frontend-* are well formed", () => {
  // Task 4.2 adds these. With none present this passes; once present each must be a
  // uniquely named Nx project tagged scope:frontend. They are deliberate violations, so
  // layer/type tags are not enforced and they are not catalogue rows.
  const names = new Map();
  const problems = [];
  for (const dir of fixtureProjects) {
    const project = readProject(dir);
    if (!project.name) problems.push(`${dir}/project.json has no name`);
    else if (names.has(project.name))
      problems.push(
        `${dir} duplicates project name ${project.name} (${names.get(project.name)})`,
      );
    else names.set(project.name, dir);
    if (!(project.tags ?? []).includes("scope:frontend"))
      problems.push(`${dir} lacks tag scope:frontend`);
  }
  assert.deepEqual(problems, []);
  if (fixtureProjects.length > 0) {
    assert.match(
      read(".kiro/specs/pl-001-frontend-foundation/design.md"),
      /tools\/fixtures\/boundary\/frontend-\*/,
      "design.md does not document frontend fixtures",
    );
  }
});

test("every project declares exactly the catalogue tags (scope:frontend, one type:, layer:)", () => {
  const problems = [];
  for (const dir of [...appProjects, ...libProjects]) {
    const row = rowFor(dir);
    if (!row) continue; // reported by the project-list test
    const tags = readProject(dir).tags ?? [];
    if (!tags.includes("scope:frontend"))
      problems.push(`${dir} lacks scope:frontend`);
    if (tags.filter((t) => t.startsWith("type:")).length !== 1)
      problems.push(`${dir} must have exactly one type: tag`);
    if (tags.filter((t) => t.startsWith("layer:")).length > 1)
      problems.push(`${dir} has more than one layer: tag`);
    const expected = row.tags.map((t) =>
      t.replace("<name>", dir.split("/").pop() ?? ""),
    );
    if (
      JSON.stringify([...tags].sort()) !== JSON.stringify([...expected].sort())
    ) {
      problems.push(
        `${dir} tags [${tags.join(", ")}] differ from catalogue [${expected.join(", ")}]`,
      );
    }
    if (dir.startsWith("libs/") && !tags.some((t) => t.startsWith("layer:")))
      problems.push(`${dir} lacks a layer: tag`);
  }
  assert.deepEqual(problems, []);
});

test("every library has a README with the six required headings", () => {
  const problems = [];
  for (const dir of libProjects) {
    const readme = join(root, dir, "README.md");
    if (!existsSync(readme)) {
      problems.push(`${dir} has no README.md`);
      continue;
    }
    const headings = readFileSync(readme, "utf8")
      .split(/\r?\n/)
      .map((l) => /^#{2,6}\s+(.+?)\s*#*$/.exec(l)?.[1]?.toLowerCase())
      .filter(Boolean);
    for (const h of REQUIRED_HEADINGS) {
      if (!headings.includes(h.toLowerCase()))
        problems.push(`${dir}/README.md lacks heading "${h}"`);
    }
  }
  assert.deepEqual(problems, []);
});

test("each library has one src/index.ts plus only the catalogue's secondary entry points", () => {
  const aliases = [
    ...read("tsconfig.base.json").matchAll(
      /"(@pantryloop\/frontend\/[^"]+)"\s*:/g,
    ),
  ].map((m) => m[1]);
  const problems = [];
  for (const dir of libProjects) {
    const row = rowFor(dir);
    if (!row) continue;
    if (!existsSync(join(root, dir, "src", "index.ts")))
      problems.push(`${dir} has no src/index.ts`);
    for (const sec of row.secondary) {
      if (!existsSync(join(root, dir, "src", sec, "index.ts")))
        problems.push(`${dir} lacks secondary entry point src/${sec}/index.ts`);
    }
    const base = `@pantryloop/${dir.replace(/^libs\//, "")}`;
    const mine = aliases.filter((a) => a === base || a.startsWith(`${base}/`));
    const allowed = new Set([
      base,
      ...row.secondary.map((s) => `${base}/${s}`),
    ]);
    if (!mine.includes(base))
      problems.push(`${dir} has no alias ${base} in tsconfig.base.json`);
    for (const a of mine)
      if (!allowed.has(a))
        problems.push(`${dir} has alias ${a} not named by the catalogue`);
    const pkgPath = join(root, dir, "package.json");
    if (existsSync(pkgPath)) {
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
      for (const key of Object.keys(pkg.exports ?? {})) {
        const ok = key === "." || row.secondary.some((s) => key === `./${s}`);
        if (!ok)
          problems.push(
            `${dir}/package.json exports "${key}" not named by the catalogue`,
          );
      }
    }
  }
  // No alias may point at a frontend library that is not in the catalogue.
  for (const a of aliases) {
    const dir = `libs/${a.replace("@pantryloop/", "")}`;
    const owner = libProjects.find((p) => dir === p || dir.startsWith(`${p}/`));
    const underFeatures = dir.startsWith("libs/frontend/features/");
    if (!owner && !underFeatures)
      problems.push(`alias ${a} does not belong to a frontend project`);
  }
  assert.deepEqual(problems, []);
});

test("library exports match the catalogue's public API column", () => {
  const problems = [];
  for (const dir of libProjects) {
    const row = rowFor(dir);
    if (!row) continue;
    const entries = [
      "src/index.ts",
      ...row.secondary.map((s) => `src/${s}/index.ts`),
    ];
    for (const entry of entries) {
      const file = join(root, dir, entry);
      if (!existsSync(file)) continue; // reported by the entry-point test
      for (const name of exportedNames(file)) {
        const permitted =
          row.symbols.has(name) || (row === featureRow && name === "routes");
        if (!permitted) {
          problems.push(
            `${posix(relative(root, file))} exports "${name}" which the catalogue does not list as public API`,
          );
        }
      }
    }
  }
  assert.deepEqual(problems, []);
});
