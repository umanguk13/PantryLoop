# Design Document

Status: Proposed, waiting for Product Owner approval of `requirements.md`, this file and `tasks.md`, and specifically of the open decisions OD-11 through OD-20 in `requirements.md`. Depends on PL-001 (`apps/frontend/mobile`, `apps/frontend/desktop`, `libs/frontend/core/platform`, electron-builder configuration, the `frontend-platform` and `desktop-unpacked` CI jobs) and ADR-0004/ADR-0010 (both Proposed). This spec installs no package and provisions no cloud resource or store account.

## Overview

PL-014 turns the two wrappers PL-001 already built into release-ready artifacts without touching their architecture. PL-001 proved the hard parts: Capacitor's security baseline (no `server.url`, no cleartext traffic, committed native projects), Electron's process isolation (`contextIsolation`, sandboxed windows, a closed IPC allowlist), and unsigned local packaging for all five desktop/mobile targets. What is missing for an actual release is mechanical and asset-level, not architectural:

1. **Real icons and splash screens** instead of PL-001's placeholders, generated from one versioned source so a future brand-asset update touches one file.
2. **A minimal, justified, and continuously checked permission list** that tracks exactly what the shipped `Platform_Port` implementations require — no more.
3. **A documented, auditable way to inject real Signing_Material at build time** that never commits a credential and always produces a clearly labelled unsigned build when no credential is supplied.
4. **Automated tests** that catch a packaging regression (missing icon, undocumented permission, committed secret, un-cleaned decoded keystore) before a human ever runs a real release.

Three design principles carry through every component:

1. **Everything PL-014 adds is config-and-asset-level.** No `Platform_Port` interface changes, no IPC channel changes, no change to `libs/frontend/core/platform`'s public API. A diff review of this spec's code should never touch a `.ts` file whose import graph crosses into business logic.
2. **Fail closed on an unset release parameter, never fall back to the PL-001 development default.** This mirrors `business-rules.md`'s rule for policy values: a release parameter left unset is a build failure, not a silent default.
3. **A Signing_Material value is never at rest in the repository and never visible in a log.** Every check that can be mechanized (secret scan, fuse inspection, cleanup verification) runs in CI, not left to a release checklist.

## Architecture

### Position in the system

```mermaid
flowchart LR
    subgraph PL001["PL-001 (unchanged)"]
        MobileWrapper["apps/frontend/mobile\n(Capacitor, android/, ios/)"]
        DesktopWrapper["apps/frontend/desktop\n(Electron main/preload)"]
        PlatformPorts["libs/frontend/core/platform\n(Platform_Ports)"]
    end

    subgraph PL014["PL-014 (this spec)"]
        ReleaseProfile["Release_Profile config\n(icons, splash, permissions,\nport parameters, channel name)"]
        AssetPipeline["Icon/splash generation pipeline"]
        ReleaseProcedure["Release_Procedure scripts\n(Gradle signing config,\nExportOptions.plist,\nelectron-builder signing wiring)"]
        PlatformTests["Platform_Test_Suite additions"]
    end

    SecretStore["Secret_Store\n(CI secrets, not provisioned here)"]

    AssetPipeline --> MobileWrapper
    ReleaseProfile --> MobileWrapper
    ReleaseProfile --> DesktopWrapper
    ReleaseProcedure --> MobileWrapper
    ReleaseProcedure --> DesktopWrapper
    SecretStore -. "env vars at build time only" .-> ReleaseProcedure
    PlatformTests -. "verifies, never signs" .-> MobileWrapper
    PlatformTests -. "verifies, never signs" .-> DesktopWrapper
    PlatformPorts -. "contract unchanged, read by FR-011 doc" .-> ReleaseProfile
```

PL-014 never imports from or modifies `libs/frontend/core/platform`'s source. It reads the port registrations (which adapters exist) to produce the Permission_Set justification document (FR-011) and nothing else crosses that boundary.

### Project structure (delta within `apps/frontend/mobile` and `apps/frontend/desktop`)

```
apps/frontend/mobile/
  release/
    assets/
      source/                      # single versioned source icon + splash design files (FR-004)
      generate-icons.mjs            # deterministic generation pipeline (NFR-003)
      generate-icons.test.mjs
    permissions.json                # declared Permission_Set + justification (FR-011)
    permissions.test.ts
    release-profile.ts              # production parameters for camera/geolocation/secure-storage/network (FR-020 to FR-025)
    release-profile.test.ts
    android-signing.md              # documented env-var names and Gradle wiring (FR-033), no values
    ios-signing.md                  # documented env-var names and ExportOptions.plist wiring (FR-033), no values
  scripts/
    package-release.mjs             # produces AAB/APK (Android) or archive (iOS), unsigned by default
    package-release.test.mjs
    unsigned-label.ts               # pure labelling function (FR-031/FR-032)
    unsigned-label.test.ts

apps/frontend/desktop/
  release/
    release-profile.ts               # production parameters for secure-storage/network (FR-022, FR-024), update channel (FR-040)
    release-profile.test.ts
    windows-signing.md                # documented env-var names (FR-033), no values
    macos-signing.md                  # documented env-var names and notarization steps (FR-033), no values
  scripts/
    cleanup-signing-material.mjs      # removes decoded Signing_Material after a job (FR-034)
    cleanup-signing-material.test.ts
    checksum.mjs                      # SHA-256 of a produced Release_Asset (SEC-005)
    checksum.test.ts

tools/scripts/
  frontend-secret-scan.mjs            # extended with new Signing_Material patterns (FR-052), existing PL-001 file
  release-signing-config.test.mjs     # security-field parity property (SEC-003/SEC-004)
```

No new Nx project is created. `release/` and the new `scripts/` files are added to the existing `mobile` and `desktop` project.json `lint`/`typecheck`/`test` targets, which already glob `src`; the targets are extended to include `release` and the new `scripts` files.

### Component responsibilities

| Component | Responsibility |
|---|---|
| Icon/splash generation pipeline (`release/assets/generate-icons.mjs`) | Reads one source asset per icon and one per splash design, emits every required density/scale/orientation file deterministically |
| `permissions.json` + `permissions.test.ts` | Single source of truth for which native permission maps to which `Platform_Port`/feature; checked against the committed manifest/plist |
| `release-profile.ts` (mobile and desktop) | Typed, validated production parameters (camera quality, geolocation accuracy/timeout, secure-storage key prefix/keychain level, network timeouts, update channel name); fails closed when a required field is unset |
| `unsigned-label.ts` | Pure function `(target, hasSigningMaterial) -> { label, manifest }`; the only logic electron-builder/Gradle packaging wraps for labelling |
| `android-signing.md`, `ios-signing.md`, `windows-signing.md`, `macos-signing.md` | Human-readable Release_Procedure: exact environment variable names, where they plug into Gradle/`ExportOptions.plist`/electron-builder, and the order of operations. No value, ever. |
| `cleanup-signing-material.mjs` | Deletes a list of decoded Signing_Material file paths; run in a CI `always()` step so it executes on success or failure |
| `checksum.mjs` | Computes and writes a SHA-256 manifest entry per produced Release_Asset |
| `frontend-secret-scan.mjs` (extended) | Adds Signing_Material file-pattern matches introduced by this spec to the existing PL-001 scanner |

## Components and Interfaces

### Icon and splash generation

```ts
// apps/frontend/mobile/release/assets/generate-icons.mjs (pure functions, Node-only, no Angular import)

export interface IconSpec {
  readonly platform: "android" | "ios";
  readonly outputPath: string;   // relative to apps/frontend/mobile
  readonly widthPx: number;
  readonly heightPx: number;
}

/** The fixed, enumerable list of files every target platform requires (FR-001, FR-002, FR-003). */
export function requiredIconSpecs(): readonly IconSpec[];
export function requiredSplashSpecs(): readonly IconSpec[];

/** Renders `sourcePath` (one master PNG/SVG per icon, per splash) into every required file. */
export async function generateIcons(sourcePath: string, specs: readonly IconSpec[]): Promise<void>;

/** Verifies every spec's file exists at its path with its exact pixel dimensions (FR-005, FR-050). */
export function verifyGenerated(specs: readonly IconSpec[]): { readonly missing: readonly IconSpec[] };
```

`generateIcons` is deterministic by construction: it uses a fixed-seed, no-dither resize library call with no timestamp or random component written into output bytes (NFR-003). `verifyGenerated` is the function the Platform_Test_Suite and the packaging task both call; FR-005's "stable message naming the missing file" is `missing.map(s => s.outputPath).join(", ")`.

### Permission_Set justification and parity check

```ts
// apps/frontend/mobile/release/permissions.ts

export interface PermissionEntry {
  readonly declaration: string;      // e.g. "android.permission.CAMERA" or "NSCameraUsageDescription"
  readonly platform: "android" | "ios";
  readonly requiredByPort: string;    // Platform_Port token name, e.g. "CAMERA"
  readonly justification: string;     // human-readable feature reference
}

export const PERMISSION_SET: readonly PermissionEntry[]; // the single documented list (FR-011)

/** Set-equality check: declared (from manifest/plist) must equal documented (PERMISSION_SET) must equal
 *  required (the ports actually registered). Returns the symmetric differences so a failure names exactly
 *  what is undeclared, over-declared or undocumented (FR-010, FR-012, FR-013, FR-051, PRV-001). */
export function diffPermissionSets(
  declared: ReadonlySet<string>,
  documented: ReadonlySet<string>,
  required: ReadonlySet<string>,
): {
  readonly undeclaredButRequired: ReadonlySet<string>;
  readonly declaredButUndocumented: ReadonlySet<string>;
  readonly documentedButNotRequired: ReadonlySet<string>;
};
```

`required` is derived once, by a small manual registry in `permissions.ts` that lists which `PERMISSION_NAMES` token (from `libs/frontend/core/platform`'s `ports.ts`) each native declaration backs — not by importing and introspecting the library at build time, because `libs/frontend/core/platform` exports no "list of registered ports" API and adding one would be exactly the kind of port-contract change this spec avoids (Overview, principle 1). The test (`permissions.test.ts`) reads the committed `AndroidManifest.xml`/`Info.plist` with the same regex PL-001's own `native-projects.test.ts` and `smoke-check.mjs` already use, so there is one parsing approach, not two.

### Release profile (fail-closed production parameters)

```ts
// apps/frontend/mobile/release/release-profile.ts
import { z } from "zod";

export const mobileReleaseProfileSchema = z.object({
  cameraPhotoQuality: z.number().int().min(1).max(100),
  geolocationTimeoutMs: z.number().int().positive(),
  geolocationMaximumAgeMs: z.number().int().nonnegative(),
  secureStorageKeyPrefix: z.string().min(1),
  secureStorageSynchronize: z.boolean(),
  networkRequestTimeoutMs: z.number().int().positive(),
  updateChannel: z.string().regex(/^[a-z][a-z0-9-]*$/),
});
export type MobileReleaseProfile = z.infer<typeof mobileReleaseProfileSchema>;

/** Throws a typed error naming every missing/invalid field; never returns a partially-defaulted profile (FR-025). */
export function loadMobileReleaseProfile(raw: unknown): MobileReleaseProfile;
```

```ts
// apps/frontend/desktop/release/release-profile.ts
import { z } from "zod";

export const desktopReleaseProfileSchema = z.object({
  secureStorageBackendMinimum: z.enum(["gnome_libsecret", "kwallet", "kwallet5", "kwallet6", "basic_text_rejected"]),
  networkRequestTimeoutMs: z.number().int().positive(),
  updateChannel: z.string().regex(/^[a-z][a-z0-9-]*$/),
});
export type DesktopReleaseProfile = z.infer<typeof desktopReleaseProfileSchema>;

export function loadDesktopReleaseProfile(raw: unknown): DesktopReleaseProfile;
```

Both loaders are called once at packaging time (not at app runtime — the running app still uses PL-001's existing `environment.production-native.ts`/`CapacitorConfig`/`main.ts` reads, unchanged). A missing or invalid field throws before `package-release.mjs`/`electron-builder` ever runs, satisfying FR-025 without touching the runtime adapters' contracts (`CameraPort`, `GeolocationPort`, `SecureStoragePort`, `NetworkStatusPort` stay exactly as PL-001 defined them; `release-profile.ts` only validates the *values* that later get threaded into the existing `capacitor.config.ts`/native build config/electron-builder config at generation time).

### Unsigned/signed labelling (pure function, no filesystem or process access)

```ts
// apps/frontend/mobile/scripts/unsigned-label.ts (shared shape; desktop reuses the same module via a relative import
// path kept inside each app per the "no cross-service/cross-app import" convention — duplicated intentionally,
// four lines, rather than adding a new shared library for one pure function)

export type ReleaseTarget = "android" | "ios" | "windows" | "macos" | "linux";

export interface LabelResult {
  readonly label: "unsigned" | "signed";
  readonly fileNameSuffix: string;   // "-unsigned" or ""
  readonly manifestField: { readonly signed: boolean };
}

/** Pure: no I/O. `hasSigningMaterial` is the already-resolved boolean the caller derived from env vars
 *  (e.g. `Boolean(process.env.CSC_LINK)` for Windows, matching PL-001's existing electron-builder.config.cjs
 *  pattern; an analogous check for Android keystore and iOS certificate/profile presence). */
export function labelRelease(target: ReleaseTarget, hasSigningMaterial: boolean): LabelResult;
```

This is deliberately the only "decision" function in the signing path. Everything else (Gradle signing config blocks, `ExportOptions.plist` generation, electron-builder's own `CSC_LINK`/`CSC_NAME` reads) is standard tool configuration documented in the `*-signing.md` files, not reimplemented logic, consistent with PL-001's `electron-builder.config.cjs` precedent of reading signing presence directly from environment variables rather than a custom resolver.

### Signing material cleanup

```ts
// apps/frontend/desktop/release/cleanup-signing-material.ts (and an Android/iOS equivalent reused by package-release.mjs)

export interface DecodedMaterial {
  readonly path: string;
}

/** Removes every path in `materials` that exists, swallowing a not-found error (idempotent), and returns
 *  the paths it actually removed. Takes an injected filesystem (exists/unlink) so it is testable without
 *  touching a real disk, and so the same function can run from a `finally`/`always()` CI step regardless
 *  of whether the preceding signing step succeeded (FR-034, FS-005). */
export function cleanupSigningMaterial(
  materials: readonly DecodedMaterial[],
  fs: { exists(path: string): boolean; unlink(path: string): void },
): readonly string[];
```

CI wiring: every workflow step that writes a decoded keystore/certificate/provisioning-profile file to the runner calls `cleanupSigningMaterial` in a step with `if: always()`, the same idiom GitHub Actions already supports and that this repository's workflows can adopt without a new mechanism.

### Checksum recording

```ts
// apps/frontend/desktop/release/checksum.ts

/** SHA-256 of the file at `path`, written to `<path>.sha256` as `"<hex>  <basename>\n"` (coreutils `sha256sum`
 *  format, so a release engineer can verify with the standard `sha256sum -c` tool). */
export async function writeChecksum(path: string, fs: { readFile(p: string): Promise<Buffer>; writeFile(p: string, data: string): Promise<void> }): Promise<string>;
```

### Update channel threading (inert field only)

```ts
// apps/frontend/desktop/src/main/auto-update.ts — PL-001 file, extended by this spec, not replaced

export type AutoUpdateCheckResult = {
  readonly status: "disabled";
  readonly reason: "AUTO_UPDATE_DISABLED";
  readonly channel: string;   // new field (FR-040); carries the configured Update_Channel through unchanged
};

export function createDisabledAutoUpdater(channel: string): AutoUpdatePort; // channel threaded in, never used to make a network call
```

The only change to a PL-001 file in this entire spec is this one new readonly field and the constructor parameter that sets it; `enabled`, `getStatus()` and the never-contacts-a-server behavior are untouched. The Mobile_Wrapper equivalent (FR-041) is not a port change at all — it is one more key in the already-existing `capacitor.config.ts`-adjacent release metadata (Android `versionName` suffix or a build-config field, documented in `android-signing.md`), because Capacitor has no `AutoUpdatePort` consumer to extend.

## Data Models

No database, no Prisma schema, no event, and no HTTP API is introduced by this spec — PL-014 has no server-side component. The only "data models" are the configuration shapes already shown above (`MobileReleaseProfile`, `DesktopReleaseProfile`, `PermissionEntry`, `IconSpec`, `LabelResult`), all defined in the Components and Interfaces section. `permissions.json` (the serialized form of `PERMISSION_SET`) is the one artifact worth a dedicated shape note:

```json
// apps/frontend/mobile/release/permissions.json (illustrative; generated from permissions.ts's PERMISSION_SET at build time, or hand-written and imported — either way, single source)
[
  {
    "declaration": "android.permission.CAMERA",
    "platform": "android",
    "requiredByPort": "CAMERA",
    "justification": "Donor listing photo capture (CapacitorCamera adapter, libs/frontend/core/platform)"
  },
  {
    "declaration": "NSCameraUsageDescription",
    "platform": "ios",
    "requiredByPort": "CAMERA",
    "justification": "Donor listing photo capture (CapacitorCamera adapter, libs/frontend/core/platform)"
  }
]
```

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Missing-file detection names exactly the missing files
For any subset of the required Icon_Set/Splash_Asset_Set specs that is absent from the filesystem, `verifyGenerated` SHALL report `missing` as exactly that subset, and SHALL report an empty `missing` set when every spec's file is present with its exact dimensions.
**Validates: Requirements FR-005, FR-050**

### Property 2: Icon/splash generation is deterministic
For any source asset bytes and any fixed tool version, running `generateIcons` twice on the same source SHALL produce byte-identical output files for every required spec.
**Validates: Requirements FR-004, NFR-003**

### Property 3: Permission set-equality diffing is exact
For any three finite sets of permission-declaration strings (`declared`, `documented`, `required`), `diffPermissionSets` SHALL return `undeclaredButRequired` equal to exactly `required - declared`, `declaredButUndocumented` equal to exactly `declared - documented`, and `documentedButNotRequired` equal to exactly `documented - required`, and SHALL return three empty sets if and only if the three input sets are pairwise equal.
**Validates: Requirements FR-010, FR-011, FR-012, FR-013, FR-051, PRV-001**

### Property 4: Release profile loading fails closed on any missing or invalid field
For any object missing one or more required `MobileReleaseProfile`/`DesktopReleaseProfile` fields, or carrying an invalid value for one, `loadMobileReleaseProfile`/`loadDesktopReleaseProfile` SHALL throw before returning any value, and SHALL never return an object with a defaulted or partially-populated field; for any object satisfying the schema completely, the loader SHALL return it unchanged.
**Validates: Requirements FR-025**

### Property 5: Signing-material pattern scanning is exact
For any candidate file path or string, the extended secret scanner SHALL flag it as a Signing_Material match if and only if it matches one of the declared patterns (keystore, `.p12`, `.mobileprovision`, push-provider config, Authenticode/notarization credential file extensions), and SHALL flag no string that matches none of them.
**Validates: Requirements FR-030, FR-052, SEC-001, SEC-002, PRV-003**

### Property 6: Unsigned/signed labelling is a total, consistent function of signing-material presence
For any Release_Target and any boolean signing-material-present flag, `labelRelease` SHALL return `label: "unsigned"` and a non-empty `fileNameSuffix` if and only if the flag is false, SHALL return `label: "signed"` and an empty `fileNameSuffix` if and only if the flag is true, and SHALL leave every other target's label computation unaffected by the flag passed for a different target (no shared mutable state between calls).
**Validates: Requirements FR-031, FR-032**

### Property 7: Signing-material cleanup is total and idempotent across any failure point
For any list of decoded-material paths and any subset of them that exists on the (simulated) filesystem at cleanup time, `cleanupSigningMaterial` SHALL remove every existing path and SHALL report success (no throw) when some or all paths are already absent, regardless of whether it is invoked after a simulated success or a simulated failure.
**Validates: Requirements FR-034, FS-005**

### Property 8: Recorded checksum always equals the artifact's actual digest
For any artifact byte content, the checksum `writeChecksum` records SHALL equal the SHA-256 digest independently recomputed over the same bytes, and changing any single byte of the content SHALL change the recorded checksum.
**Validates: Requirements SEC-005**

### Property 9: Security-relevant packaging fields are identical whether or not signing is configured
For any signing-environment-variable state (absent, present-and-valid, present-and-malformed), the security-relevant fields of the generated packaging configuration — Electron fuses (`onlyLoadAppFromAsar`, `enableEmbeddedAsarIntegrityValidation`, `runAsNode`, `enableNodeOptionsEnvironmentVariable`, `enableNodeCliInspectArguments`) and the Android/iOS manifest flags (`allowBackup`, `usesCleartextTraffic`, App Transport Security) — SHALL be identical to their value in the unsigned baseline configuration.
**Validates: Requirements SEC-003, SEC-004**

### Property 10: Update channel value passes through the disabled auto-updater unchanged
For any non-empty channel-name string matching the configured pattern, `createDisabledAutoUpdater(channel).checkForUpdates()` SHALL resolve to a result whose `channel` field equals the input string exactly, whose `status` is always `"disabled"`, and which SHALL make no network call for any input.
**Validates: Requirements FR-040, FR-041**

### Reflection on property coverage

FR-050 was folded into Property 1 (not split out) because `verifyGenerated` is a single function whose correctness over the "missing" and "present-with-right-dimensions" cases is one input/output relationship. FR-031 and FR-032 collapsed into Property 6 because they are the true/false branches of one total function — testing the function exhaustively over both branches and over no-cross-target-effect subsumes both requirements without duplication. FR-030 and FR-052 collapsed into Property 5 because both describe "the same scanner must be exact," differing only in whether the candidate string comes from documentation/script source or from a committed file path — the scanner itself does not know or care which. SEC-001/SEC-002/PRV-003 ride on the same Property 5 guarantee rather than getting independent properties, because "never commits," "never logs," and "never resembles a real value in docs" are all instances of the same pattern-match-exactness check applied to different corpora (git tree, CI log text, documentation text), not independently varying behaviors. NFR-003 is not a separate property from Property 2; determinism is exactly what FR-004 already asks for. FR-033, FR-035, FR-036, FR-037, FR-053, FR-054, NFR-001, NFR-002, NFR-004, FR-023 (file-absence half) and PRV-002 are not convertible into "for all inputs" statements — they are fixed-configuration or fixed-scenario facts (documented variable names, one CI job's trigger paths, one regression check of an existing PL-001 guarantee) and are covered as unit/integration/example tests in Testing Strategy instead.

## Error Handling

- **Missing Icon_Set/Splash_Asset_Set file**: `verifyGenerated`'s non-empty `missing` list fails the packaging task with a message listing every missing `outputPath` (FS-001). No partial package is produced.
- **Undeclared-but-required, declared-but-undocumented, or documented-but-not-required permission**: `diffPermissionSets`'s non-empty result fails the Platform_Test_Suite with the exact three sets printed, so a reviewer sees precisely which permission is wrong and in which direction (FS-002).
- **Missing production Release_Profile field**: `loadMobileReleaseProfile`/`loadDesktopReleaseProfile` throws a `ReleaseProfileInvalidError` naming every failing field (Zod's `issues`), caught at the top of `package-release.mjs`/the electron-builder pre-build step and reported as a build failure, never a silently-defaulted value (FS-007).
- **No Signing_Material configured**: not an error. `labelRelease` returns the unsigned branch; the build proceeds and produces a clearly labelled `Unsigned_Build` (FS-003).
- **Signing_Material configured for only some targets**: not an error. Each target's packaging step reads only its own environment variables; an absent variable for one target does not affect another target's branch (FS-004).
- **Decoded Signing_Material left on a runner after a failed job**: `cleanupSigningMaterial` runs in an `if: always()` CI step and removes it regardless of the preceding step's outcome (FS-005).
- **A new Signing_Material file type is committed by accident**: the extended `frontend-secret-scan.mjs` pattern list catches it and fails CI before merge (FS-006).
- **Real credential value accidentally typed into documentation or a script**: Property 5's scanner, run over `release/*.md` and the new scripts in CI, catches a string matching a Signing_Material pattern (SEC-001, SEC-002, PRV-003).

## Testing Strategy

### Unit and property tests (no real signing, no real native toolchain required)

- `generate-icons.test.mjs`: unit test for `requiredIconSpecs`/`requiredSplashSpecs` returning the exact platform density/scale list named in FR-001 to FR-003 (example test, fixed enumerable set); property test for Property 2 (determinism) and Property 1 (missing-file detection), both pure-function tests with no filesystem beyond a temp directory fast-check can generate into.
- `permissions.test.ts`: property test for Property 3 (`diffPermissionSets`); example test that the committed `AndroidManifest.xml`/`Info.plist` parse to a `declared` set matching `PERMISSION_SET`'s `documented` set today (regression-style, catches drift immediately rather than only in CI's broader run).
- `release-profile.test.ts` (mobile and desktop): property test for Property 4; example tests for each individual required field's absence (one per field, as a boundary/edge-case complement to the property's broader search).
- `unsigned-label.test.ts`: property test for Property 6, including the "no cross-target effect" clause by calling the function twice with different targets and asserting the results are independent (pure function, no shared state to even test against, but the property test documents the invariant explicitly).
- `cleanup-signing-material.test.ts`: property test for Property 7, using fast-check to generate arbitrary path lists and arbitrary "already removed" subsets against an in-memory fake filesystem.
- `checksum.test.ts`: property test for Property 8, generating arbitrary byte buffers and asserting the written checksum matches Node's own `crypto.createHash("sha256")` recomputed independently, and that flipping one byte changes it.
- `release-signing-config.test.mjs` (new, under `tools/scripts/`, following the existing `builder-config.test.mjs` pattern): property test for Property 9, generating arbitrary combinations of present/absent/malformed signing env vars and asserting the fuse and manifest-flag subset of the resulting config object is unchanged.
- `auto-update.test.ts` (extending PL-001's existing file): property test for Property 10.
- `frontend-secret-scan.test.mjs` (extending PL-001's existing `test:frontend-secret-scan`): property test for Property 5, generating arbitrary strings and asserting the scanner's flag decision matches a reference predicate built from the same pattern list, plus the existing example-based regression cases for the concrete new patterns this spec adds (keystore, `.mobileprovision`, push-provider config, if not already covered by the existing `.gitignore`-derived pattern list).

### Example/integration tests (fixed scenarios, infrastructure, or regression of existing PL-001 guarantees)

- `package-release.test.mjs` (mobile): asserts the Android release build type produces an `.aab` by default (FR-037) and that a documented alternative Gradle task produces a universal `.apk`; asserts no second native project tree is created (FR-036).
- `builder-config.test.mjs` (desktop, existing PL-001 file, extended): regression assertion that `Boolean(process.env.CSC_LINK)`/`process.env.CSC_NAME || null` still gate signing exactly as before (FR-035).
- `android-signing.md`/`ios-signing.md`/`windows-signing.md`/`macos-signing.md` consistency test: a small script test asserting every environment variable name mentioned in each doc is referenced by the corresponding build script, catching doc/script drift (FR-033).
- CI integration (`frontend-platform` job extension, `desktop-unpacked.yml` extension): runs the Unsigned_Build path end-to-end for all five targets on every relevant change (FR-053), and a separate, clearly-scoped job variant that injects a fake, obviously-not-real test credential (for example a throwaway self-signed Windows certificate generated inside the job itself, never committed) to exercise the signed-labelling branch without producing anything uploaded or published (FR-054).
- `CapacitorPushReadiness` regression: re-run PL-001's existing push-readiness unit tests against the release Permission_Set/parameters to confirm `register()` still resolves to `unavailable`/`failed` rather than throwing, with no provider configured (FR-023, PRV-002).
- Secret-scan file-presence regression: extends the existing `frontend-secret-scan.test.mjs`/`ci-no-secrets.test.mjs` assertions to the new file patterns (FS-006), as an example-based check that today's repository tree contains none of them, complementing Property 5's exactness guarantee.

### Property test configuration

Every property test uses `fast-check` (already a workspace dependency per PL-003's precedent and PL-001's `shared-testing` helper that sets a minimum of 100 iterations), tagged with a comment of the form `// Feature: pl-014-mobile-desktop-packaging, Property N: <title>`, run through the existing Vitest-based unit-test builder PL-001 configured for `apps/frontend/mobile` and `apps/frontend/desktop`.

## Deployment considerations

No new deployable is introduced. `apps/frontend/mobile` and `apps/frontend/desktop` already exist as Nx projects with `build`, `lint`, `typecheck` and `test` targets from PL-001; this spec adds `release/` source files and extends those same targets' globs, plus new `package-release`/signing-adjacent targets that call the documented, unimplemented-credential Release_Procedure. No Dockerfile changes (neither wrapper runs in a container). No cloud resource is provisioned. New CI steps are added to the existing `frontend-platform` job in `ci.yml` and to `desktop-unpacked.yml`; a new workflow is introduced only if the Android/iOS build steps need a runner image (`macos-latest` for iOS, already used by `desktop-unpacked.yml`) that the existing jobs do not request — this is a task-level decision, not a design-level one, and either way reads no secret per NFR-004/FR-053.

## Security and privacy

- **No Signing_Material at rest or in a log.** Property 5 plus the existing `ci-no-secrets.test.mjs`/`frontend-secret-scan.mjs` machinery (PL-001) together cover both halves: nothing committed, nothing logged.
- **Fail closed, not default, on an unset release parameter.** Property 4 enforces this mechanically for both wrappers' release profiles, consistent with `business-rules.md`'s policy-value rule (the same pattern PL-003 uses for `POLICY_NOT_CONFIGURED`, adapted to a build-time rather than request-time failure since PL-014 has no HTTP API).
- **No security-relevant packaging field changes between signed and unsigned builds.** Property 9 is the mechanical guarantee that adding a Code_Signing_Certificate later cannot accidentally also relax a fuse or a manifest flag, closing the risk that a release engineer's first real signed build silently ships a weaker security baseline than every unsigned CI build already tested.
- **Minimal permission surface, continuously checked.** Property 3 keeps the Permission_Set from drifting silently in either direction (missing a needed permission breaks a feature at runtime; keeping a stale unused one is unreviewed attack surface), matching ADR-0010's "permissions are added one at a time, by a feature spec that states why" rule.
- **No push-provider configuration committed.** FR-023's example test plus the existing `.gitignore` patterns (`**/app/google-services.json`, `**/GoogleService-Info.plist`) keep this the same explicit gap PL-001 already documented, not a new risk.

## Observability

Release tooling is Node scripts run by a human or CI, not a running service, so there is no request-scoped correlation ID. Each script logs to stdout/stderr only; `checksum.mjs`'s output is the auditable record a release engineer keeps (artifact path, SHA-256, target, signed/unsigned label). No structured JSON logger is introduced because there is no `libs/backend/common`-style log aggregation target for a one-shot CLI script, and PL-014 does not provision one.

## Open points for PL-014 tasks

The exact Android Gradle signing-config block syntax, the exact `ExportOptions.plist` template, the precise set of Windows cloud-HSM environment variable names (which cloud-HSM vendor, if any, is still OD-18), and the exact CI runner matrix for the Android/iOS Unsigned_Build steps are implementation-level decisions made in `tasks.md`, not fixed here, mirroring ADR-0010's own precedent of leaving such specifics to the owning spec's task list.
