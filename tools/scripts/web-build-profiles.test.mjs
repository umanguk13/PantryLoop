// PL-001 tasks 28.3 and 28.4, Requirements 4.5, 4.8, 4.9, 35.2, 35.3. Builds each profile into a temp directory and
// inspects the real output. Slow (three Angular builds), so it is a separate script:
//   pnpm test:web-build-profiles
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { prepareConfig } from "./prepare-web-config.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const MARKER = "PANTRYLOOP_DEV_ONLY_a7c1e9";
// Marker of the development-only component gallery route (apps/frontend/web/src/dev).
const GALLERY_MARKER = "PANTRYLOOP_GALLERY_ROUTE_3e9d41";
// Marker in the gallery sections, plus strings that only the gallery contains.
const GALLERY_CONTENT_MARKER = "PANTRYLOOP_GALLERY_CONTENT_5b2f08";
const GALLERY_STRINGS = [
  "Component gallery (development only)",
  "pl-dev-gallery",
  "gallery.form.quantity.error",
];
let base;

function* walk(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, e.name);
    if (e.isDirectory()) yield* walk(full);
    else yield full;
  }
}

function build(configuration) {
  const out = join(base, configuration);
  const r = spawnSync(
    "pnpm",
    [
      "exec",
      "nx",
      "build",
      "web",
      "-c",
      configuration,
      `--outputPath=${out}`,
      "--skip-nx-cache",
    ],
    { cwd: root, encoding: "utf8", shell: true },
  );
  assert.equal(
    r.status,
    0,
    `${configuration} build failed:\n${r.stdout}\n${r.stderr}`,
  );
  return [...walk(out)];
}

const contains = (files, needle) =>
  files.some(
    (f) =>
      /\.(js|map|html|json)$/.test(f) &&
      readFileSync(f, "latin1").includes(needle),
  );
const configFiles = (files) =>
  files.filter((f) => /(^|[\\/])config[^\\/]*\.json$/.test(f));

before(() => {
  base = mkdtempSync(join(tmpdir(), "web-profiles-"));
});
after(() => rmSync(base, { recursive: true, force: true }));

describe("web build profiles", { timeout: 900_000 }, () => {
  it("production output has no config.json and no dev-only code", () => {
    const files = build("production");
    assert.deepEqual(configFiles(files), []);
    assert.equal(contains(files, MARKER), false);
    assert.equal(contains(files, "__pantryloopDev"), false);
    // Requirement 35.3: the gallery route and its component are absent from production output.
    assert.equal(contains(files, GALLERY_MARKER), false);
    assert.equal(contains(files, GALLERY_CONTENT_MARKER), false);
    for (const text of GALLERY_STRINGS) {
      assert.equal(contains(files, text), false, `${text} in production`);
    }
  });

  it("production-native output has no config.json and no dev-only code", () => {
    const files = build("production-native");
    assert.deepEqual(configFiles(files), []);
    assert.equal(contains(files, MARKER), false);
    assert.equal(contains(files, GALLERY_MARKER), false);
    assert.equal(contains(files, GALLERY_CONTENT_MARKER), false);
    for (const text of GALLERY_STRINGS) {
      assert.equal(
        contains(files, text),
        false,
        `${text} in production-native`,
      );
    }
  });

  it("development output contains the dev-only chunk (positive control)", () => {
    const files = build("development");
    assert.equal(contains(files, MARKER), true);
    assert.equal(contains(files, GALLERY_MARKER), true);
    assert.equal(contains(files, GALLERY_CONTENT_MARKER), true);
    for (const text of GALLERY_STRINGS) {
      assert.equal(contains(files, text), true, `${text} in development`);
    }
    // The dev-server proxy answers /config.json from disk; no build copies a config file.
    assert.deepEqual(configFiles(files), []);
  });
});

// PL-001 task 28.7, Requirements 33.1, 33.2, 33.3.
const projectJsonPath = join(root, "apps/frontend/web/project.json");
const toBytes = (v) => {
  const m = /^(\d+(?:\.\d+)?)(kb|mb)?$/i.exec(v);
  assert.ok(m, `bad budget value ${v}`);
  return (
    Number(m[1]) * ({ kb: 1024, mb: 1024 * 1024 }[m[2]?.toLowerCase()] ?? 1)
  );
};

describe("web bundle budgets and lazy loading", { timeout: 900_000 }, () => {
  it("both production configurations define error budgets", () => {
    const project = JSON.parse(readFileSync(projectJsonPath, "utf8"));
    for (const name of ["production", "production-native"]) {
      const budgets = project.targets.build.configurations[name].budgets;
      assert.ok(Array.isArray(budgets), `${name} has budgets`);
      const types = budgets.map((b) => b.type);
      for (const t of ["initial", "anyScript", "bundle", "anyComponentStyle"]) {
        assert.ok(types.includes(t), `${name} has a ${t} budget`);
      }
      for (const b of budgets) {
        assert.ok(b.maximumError, `${name} ${b.type} has maximumError`);
        assert.ok(toBytes(b.maximumWarning) < toBytes(b.maximumError));
      }
    }
    assert.deepEqual(
      project.targets.build.configurations.production.budgets,
      project.targets.build.configurations["production-native"].budgets,
    );
  });

  it("route code, catalogs and fonts are separate lazy files, and the measured size fits the budget", () => {
    const out = join(base, "production");
    if (!existsSync(out)) build("production");
    const browser = join(out, "browser");
    const files = [...walk(browser)].map((f) => f.slice(browser.length + 1));
    const read = (f) => readFileSync(join(browser, f), "utf8");
    const index = read("index.html");
    // Initial files are the ones index.html loads (script tags, modulepreload, stylesheet).
    const initial = new Set(
      [...index.matchAll(/(?:src|href)="([^"]+\.(?:js|css))"/g)].map((m) =>
        m[1].replace(/^\.?\//, ""),
      ),
    );
    assert.ok([...initial].some((f) => f.startsWith("main-")));
    let initialBytes = 0;
    for (const f of initial) initialBytes += statSync(join(browser, f)).size;
    const budgets = JSON.parse(readFileSync(projectJsonPath, "utf8")).targets
      .build.configurations.production.budgets;
    const initialBudget = budgets.find((b) => b.type === "initial");
    assert.ok(initialBytes < toBytes(initialBudget.maximumWarning));

    // Route chunks: the login and forbidden components are lazy, not in any initial file.
    const scripts = files.filter((f) => f.endsWith(".js"));
    const lazy = scripts.filter((f) => !initial.has(f));
    assert.ok(
      lazy.length >= 2,
      "at least the login and forbidden chunks are lazy",
    );
    const lazyText = lazy.map(read).join("\n");
    assert.match(lazyText, /forbidden|login/i);
    const initialText = [...initial]
      .filter((f) => f.endsWith(".js"))
      .map(read)
      .join("\n");
    // Strings that live only in the route components must not be in an initial file.
    const routeSource = (name) =>
      readFileSync(
        join(root, "apps/frontend/web/src/app/routes", name),
        "utf8",
      );
    for (const [file, selector] of [
      ["forbidden-page.component.ts", /selector:\s*"([^"]+)"/],
      ["login-page.component.ts", /selector:\s*"([^"]+)"/],
    ]) {
      const sel = selector.exec(routeSource(file))?.[1];
      assert.ok(sel, `selector in ${file}`);
      assert.equal(initialText.includes(sel), false, `${sel} in initial JS`);
      assert.equal(lazyText.includes(sel), true, `${sel} in a lazy chunk`);
    }

    // Translation catalogs are runtime assets, not bundled: no JS or HTML holds catalog text.
    const catalogs = files.filter((f) =>
      /^assets[\\/]i18n[\\/].+\.json$/.test(f),
    );
    assert.ok(catalogs.length >= 2, "catalog files are copied as assets");
    for (const c of catalogs) {
      const leaves = (o) =>
        Object.values(o).flatMap((v) =>
          typeof v === "object" && v !== null ? leaves(v) : [v],
        );
      const values = leaves(JSON.parse(read(c))).filter(
        (v) => typeof v === "string" && v.length >= 16,
      );
      assert.ok(values.length > 0);
      for (const v of values) {
        const needle = JSON.stringify(v).slice(1, -1);
        assert.equal(
          initialText.includes(needle),
          false,
          `${c} text in initial JS`,
        );
        assert.equal(
          lazyText.includes(needle),
          false,
          `${c} text in a lazy chunk`,
        );
        assert.equal(index.includes(needle), false, `${c} text in index.html`);
      }
    }

    // Fonts: separate woff2 files per script, selected by unicode-range, never embedded.
    const fonts = files.filter((f) => f.endsWith(".woff2"));
    for (const script of ["latin", "devanagari", "gujarati"]) {
      assert.ok(
        fonts.some((f) => f.includes(script)),
        `${script} font file`,
      );
    }
    const textFiles = files.filter((f) => /\.(js|css|html)$/.test(f));
    for (const f of textFiles) {
      assert.equal(
        /data:(font|application\/(font|x-font))/i.test(read(f)),
        false,
        `${f} embeds font bytes`,
      );
    }
    // index.html may inline critical CSS with @font-face declarations, never the bytes.
    const faces = [...index.matchAll(/@font-face\{[^}]*\}/g)].map((m) => m[0]);
    assert.ok(faces.length >= 3);
    for (const face of faces) {
      assert.match(face, /unicode-range:/);
      assert.match(face, /url\("\.\/media\/[^"]+\.woff2"\)/);
    }
  });

  it("an exceeded budget fails the build", () => {
    const original = readFileSync(projectJsonPath, "utf8");
    const project = JSON.parse(original);
    project.targets.build.configurations.production.budgets = [
      { type: "initial", maximumWarning: "10kb", maximumError: "20kb" },
    ];
    try {
      writeFileSync(projectJsonPath, JSON.stringify(project, null, 2));
      const out = join(base, "budget-fail");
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
          "--outputStyle=static",
        ],
        { cwd: root, encoding: "utf8", shell: true },
      );
      assert.notEqual(r.status, 0, "build must fail");
      assert.match(`${r.stdout}${r.stderr}`, /budget/i);
    } finally {
      writeFileSync(projectJsonPath, original);
    }
  });
});

describe("prepare-web-config", () => {
  it("creates the local config from the example and never overwrites it", () => {
    const dir = join(base, "proj");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "config.example.json"), '{"a":1}');
    assert.equal(prepareConfig(dir).created, true);
    const target = join(dir, "config.development.json");
    assert.equal(readFileSync(target, "utf8"), '{"a":1}');
    writeFileSync(target, '{"edited":true}');
    assert.equal(prepareConfig(dir).created, false);
    assert.equal(readFileSync(target, "utf8"), '{"edited":true}');
    assert.ok(existsSync(target));
  });
});
