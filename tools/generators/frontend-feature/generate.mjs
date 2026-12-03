// Scaffolds a new frontend feature library (Requirement 14.5).
//   node tools/generators/frontend-feature/generate.mjs <name>
//   pnpm generate:frontend-feature <name>
// <name> is kebab-case, for example `donor-listings`. The generator creates libs/frontend/features/<name>
// with the same layout as the libs under libs/frontend/core and libs/frontend/shared, and adds the
// `@pantryloop/frontend/features/<name>` alias to tsconfig.base.json.
// Nothing is overwritten: the generator fails if the library directory or the alias already exists.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { format } from "prettier";

const defaultRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../..",
);
const NAME_PATTERN = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

export function validateName(name) {
  if (typeof name !== "string" || !NAME_PATTERN.test(name)) {
    throw new Error(
      `Invalid feature name "${String(name)}". Use kebab-case: lowercase letters, digits and single hyphens, starting with a letter.`,
    );
  }
}

const titleCase = (name) =>
  name
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");

/** Repo-relative path (forward slashes) to file text, before formatting. */
export function filesFor(name) {
  const dir = `libs/frontend/features/${name}`;
  const project = {
    name: `features-${name}`,
    $schema: "../../../../node_modules/nx/schemas/project-schema.json",
    projectType: "library",
    sourceRoot: `${dir}/src`,
    tags: ["type:lib", "scope:frontend", "layer:feature", `feature:${name}`],
    targets: {
      lint: {
        executor: "nx:run-commands",
        options: { command: "eslint src", cwd: dir },
      },
      typecheck: {
        executor: "nx:run-commands",
        options: { command: "tsc -p tsconfig.json --noEmit", cwd: dir },
      },
      test: {
        executor: "nx:run-commands",
        options: {
          command: `vitest run --config ${"../".repeat(dir.split("/").length)}tools/testing/vitest.config.mjs`,
          cwd: dir,
        },
      },
    },
  };
  const tsconfig = {
    extends: "../../../../tsconfig.frontend.base.json",
    compilerOptions: {
      noEmit: true,
      allowImportingTsExtensions: true,
      verbatimModuleSyntax: true,
      types: ["node"],
    },
    include: ["src/**/*.ts"],
  };
  const pkg = {
    name: `@pantryloop/frontend-features-${name}`,
    version: "0.0.0",
    private: true,
    type: "module",
  };
  const translations = { [name]: { title: titleCase(name) } };
  const readme = `# ${dir}
## Responsibility
${titleCase(name)} feature: routes, components and feature state.
## Public API
\`src/index.ts\`, exporting only \`routes\` and public types.
## Allowed dependencies
\`core/*\`, \`shared/*\`.
## Forbidden dependencies
Any other \`feature:<name>\` library.
## App-specific or reusable
Reusable within the app
## Testing expectations
Component + E2E, per owning spec.
`;
  const routes = `/** Route registration for the ${name} feature. The web app lazy-loads and mounts these routes. */
export interface FeatureRoute {
  readonly path: string;
  readonly title?: string;
}

export const routes: readonly FeatureRoute[] = [];
`;
  const index = `export { routes } from "./routes.ts";
export type { FeatureRoute } from "./routes.ts";
`;
  const test = `import { expect, test } from "vitest";
import * as entry from "./index.ts";

test("public entry point exports routes", () => {
  expect(Array.isArray(entry.routes)).toBe(true);
});

test("routes have unique, non-empty paths", () => {
  const paths = entry.routes.map((route) => route.path);
  expect(new Set(paths).size).toBe(paths.length);
});
`;
  return {
    [`${dir}/package.json`]: JSON.stringify(pkg),
    [`${dir}/project.json`]: JSON.stringify(project),
    [`${dir}/tsconfig.json`]: JSON.stringify(tsconfig),
    [`${dir}/README.md`]: readme,
    [`${dir}/src/index.ts`]: index,
    [`${dir}/src/routes.ts`]: routes,
    [`${dir}/src/index.test.ts`]: test,
    [`${dir}/src/i18n/en.json`]: JSON.stringify(translations),
  };
}

const PARSERS = { ".ts": "typescript", ".json": "json", ".md": "markdown" };

async function formatted(path, text) {
  const parser = PARSERS[path.slice(path.lastIndexOf("."))];
  return parser === undefined ? text : format(text, { parser, filepath: path });
}

/** Creates the library and the alias. Returns the repo-relative paths written. */
export async function generateFeature(name, root = defaultRoot) {
  validateName(name);
  const dir = `libs/frontend/features/${name}`;
  if (existsSync(join(root, dir))) {
    throw new Error(`${dir} already exists. Nothing was changed.`);
  }
  const aliasFile = join(root, "tsconfig.base.json");
  const alias = `@pantryloop/frontend/features/${name}`;
  const tsconfig = JSON.parse(readFileSync(aliasFile, "utf8"));
  const paths = tsconfig.compilerOptions?.paths;
  if (paths === undefined) {
    throw new Error("tsconfig.base.json has no compilerOptions.paths.");
  }
  if (alias in paths) {
    throw new Error(`Alias ${alias} already exists. Nothing was changed.`);
  }
  paths[alias] = [`./${dir}/src/index.ts`];

  const written = [];
  for (const [path, text] of Object.entries(filesFor(name))) {
    const full = join(root, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, await formatted(path, text), "utf8");
    written.push(path);
  }
  writeFileSync(
    aliasFile,
    await formatted("tsconfig.base.json", JSON.stringify(tsconfig)),
    "utf8",
  );
  written.push("tsconfig.base.json");
  return written;
}

async function main() {
  const name = process.argv[2];
  if (name === undefined) {
    console.error(
      "Usage: node tools/generators/frontend-feature/generate.mjs <name>",
    );
    process.exit(1);
  }
  try {
    for (const path of await generateFeature(name))
      console.log(`wrote ${path}`);
    console.log(
      `Next: pnpm nx run-many -t lint typecheck test -p features-${name}`,
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
