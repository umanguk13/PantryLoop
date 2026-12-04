// electron-builder configuration (PL-001 task 39.1, OD-F7).
// Packages the directory produced by `scripts/bundle.mjs`. That directory holds two bundled files, the Web_App
// build and a package.json without dependencies, so nothing from `node_modules` is shipped except Electron itself.
// Targets and unset signing references are defined by task 39.2. Nothing here publishes.
const path = require("node:path");

const repoRoot = path.resolve(__dirname, "../../..");

/** @type {import("electron-builder").Configuration} */
module.exports = {
  appId: "in.pantryloop.desktop",
  productName: "PantryLoop",
  electronVersion: require(path.join(repoRoot, "package.json")).devDependencies
    .electron,
  directories: {
    app: path.join(repoRoot, "dist/apps/frontend/desktop/app"),
    output: path.join(repoRoot, "dist/apps/frontend/desktop/package"),
  },
  files: ["main.js", "preload.js", "web/**/*", "package.json"],
  asar: true,
  // Electron fuses (task 39.4, Requirement 26.7). electron-builder flips them after packing and before signing.
  electronFuses: {
    onlyLoadAppFromAsar: true,
    enableEmbeddedAsarIntegrityValidation: true,
    runAsNode: false,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
  },
  npmRebuild: false,
  nodeGypRebuild: false,
  publish: null,
  // Unsigned local package targets (task 39.2). Nothing is signed, notarized or published here.
  win: {
    target: [{ target: "nsis", arch: ["x64"] }],
    // Signing is only attempted when the CI environment supplies certificate variables (CSC_LINK, CSC_KEY_PASSWORD,
    // read by electron-builder itself). They are unset locally, so the local package is unsigned.
    signAndEditExecutable: Boolean(process.env.CSC_LINK),
  },
  mac: {
    target: [
      { target: "dmg", arch: ["x64", "arm64"] },
      { target: "zip", arch: ["x64", "arm64"] },
    ],
    // Identity comes from CSC_NAME (unset locally). With no identity the build stays unsigned.
    identity: process.env.CSC_NAME || null,
    // Notarization needs APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD and APPLE_TEAM_ID, all unset locally.
    notarize: false,
  },
  linux: {
    target: [
      { target: "AppImage", arch: ["x64"] },
      { target: "deb", arch: ["x64"] },
    ],
    category: "Utility",
    maintainer: "PantryLoop",
  },
  // Update channel and server are intentionally not configured. Task 39.3 adds a disabled update port, and the
  // channel will come from the unset PANTRYLOOP_UPDATE_CHANNEL / PANTRYLOOP_UPDATE_URL variables in a later phase.
};
