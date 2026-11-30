// Run with: node --test apps/frontend/desktop/scripts/bundle.test.mjs
import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { builtinModules } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { bundleDesktop, PACKAGED_LAYOUT } from "./bundle.mjs";

const here = dirname(fileURLToPath(import.meta.url));
let tmp;
let outDir;

before(async () => {
  tmp = await mkdtemp(join(tmpdir(), "pl-desktop-bundle-"));
  const webBuildDir = join(tmp, "browser");
  await mkdir(webBuildDir, { recursive: true });
  await writeFile(
    join(webBuildDir, "index.html"),
    "<!doctype html><title>t</title>",
  );
  outDir = join(tmp, "app");
  await bundleDesktop({ outDir, webBuildDir });
});

after(async () => {
  await rm(tmp, { recursive: true, force: true });
});

test("produces single-file main and preload plus the web root", async () => {
  for (const name of [
    PACKAGED_LAYOUT.main,
    PACKAGED_LAYOUT.preload,
    "package.json",
  ]) {
    assert.ok((await stat(join(outDir, name))).isFile(), name);
  }
  assert.ok(
    (await stat(join(outDir, PACKAGED_LAYOUT.webDir, "index.html"))).isFile(),
  );
});

test("bundles require only electron and Node built-ins", async () => {
  const allowed = new Set(["electron", ...builtinModules]);
  for (const file of [PACKAGED_LAYOUT.main, PACKAGED_LAYOUT.preload]) {
    const source = await readFile(join(outDir, file), "utf8");
    const required = [...source.matchAll(/require\(["']([^"']+)["']\)/g)].map(
      (m) => m[1],
    );
    for (const name of required) {
      assert.ok(
        allowed.has(name.replace(/^node:/, "")) || allowed.has(name),
        `${file} requires ${name}`,
      );
    }
    assert.ok(required.includes("electron"), `${file} should require electron`);
  }
});

test("app package.json declares no dependencies and points at main", async () => {
  const pkg = JSON.parse(await readFile(join(outDir, "package.json"), "utf8"));
  assert.equal(pkg.main, PACKAGED_LAYOUT.main);
  assert.equal(pkg.dependencies, undefined);
  assert.equal(pkg.devDependencies, undefined);
});

test("main.ts resolves the preload file and web root named by the layout", async () => {
  const main = await readFile(join(here, "../src/main/main.ts"), "utf8");
  assert.ok(main.includes(`"${PACKAGED_LAYOUT.preload}"`));
  assert.ok(main.includes(`"${PACKAGED_LAYOUT.webDir}"`));
});

test("fails clearly when the web build is missing", async () => {
  await assert.rejects(
    bundleDesktop({
      outDir: join(tmp, "x"),
      webBuildDir: join(tmp, "missing"),
    }),
    /Web_App production build not found/,
  );
});
