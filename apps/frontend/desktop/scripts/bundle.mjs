// Assembles the Electron app directory that electron-builder packages (PL-001 task 39.1, OD-F7).
//
//   <outDir>/main.js       Desktop_Main as one CommonJS file
//   <outDir>/preload.js    Desktop_Preload as one CommonJS file (sandboxed preload cannot require siblings)
//   <outDir>/web/          Web_App production build, the root served by the `app://` protocol handler
//   <outDir>/package.json  name, version, main. No dependencies: every import is bundled except `electron`.
//
// Nothing is signed, published or uploaded here.
import { build } from "esbuild";
import { cp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const desktopRoot = resolve(here, "..");
const repoRoot = resolve(desktopRoot, "../../..");

/** Names that `src/main/main.ts` resolves relative to `__dirname`. Keep in sync with that file. */
export const PACKAGED_LAYOUT = Object.freeze({
  main: "main.js",
  preload: "preload.js",
  webDir: "web",
});

const SHARED_ESBUILD_OPTIONS = {
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node24",
  external: ["electron"],
  sourcemap: false,
  minify: false,
  legalComments: "none",
  logLevel: "warning",
  tsconfig: join(desktopRoot, "tsconfig.json"),
};

export async function bundleDesktop({
  outDir = join(repoRoot, "dist/apps/frontend/desktop/app"),
  webBuildDir = join(repoRoot, "dist/apps/frontend/desktop/web-build/browser"),
} = {}) {
  const indexHtml = join(webBuildDir, "index.html");
  try {
    await stat(indexHtml);
  } catch {
    throw new Error(
      `Web_App production build not found at ${webBuildDir} (missing index.html).`,
    );
  }

  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });

  await build({
    ...SHARED_ESBUILD_OPTIONS,
    entryPoints: [join(desktopRoot, "src/main/main.ts")],
    outfile: join(outDir, PACKAGED_LAYOUT.main),
  });
  await build({
    ...SHARED_ESBUILD_OPTIONS,
    entryPoints: [join(desktopRoot, "src/preload/preload.ts")],
    outfile: join(outDir, PACKAGED_LAYOUT.preload),
  });

  await cp(webBuildDir, join(outDir, PACKAGED_LAYOUT.webDir), {
    recursive: true,
  });

  const rootPackage = JSON.parse(
    await readFile(join(repoRoot, "package.json"), "utf8"),
  );
  const appPackage = {
    name: "pantryloop-desktop",
    productName: "PantryLoop",
    version: rootPackage.version ?? "0.0.0",
    description: "PantryLoop desktop app",
    author: "PantryLoop",
    main: PACKAGED_LAYOUT.main,
    private: true,
  };
  await writeFile(
    join(outDir, "package.json"),
    `${JSON.stringify(appPackage, null, 2)}\n`,
  );
  return { outDir, appPackage };
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const result = await bundleDesktop({
    ...(process.argv[2] ? { outDir: resolve(process.argv[2]) } : {}),
    ...(process.argv[3] ? { webBuildDir: resolve(process.argv[3]) } : {}),
  });
  console.log(`Desktop app directory ready: ${result.outDir}`);
}
