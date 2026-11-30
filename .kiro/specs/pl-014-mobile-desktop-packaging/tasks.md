# Implementation Plan: PL-014 Mobile and Desktop Packaging

## Overview

Status: Proposed, waiting for Product Owner approval of `requirements.md`, `design.md` and this file, and specifically of the open decisions OD-11 through OD-20 in `requirements.md`. Implementation language is TypeScript/Node (matching `apps/frontend/mobile` and `apps/frontend/desktop`, both already TypeScript projects per PL-001), so no language-selection question is needed; `design.md` is written directly in TypeScript, not pseudocode.

This plan extends `apps/frontend/mobile` and `apps/frontend/desktop` as PL-001 delivered them. It adds no `Platform_Port` interface, no IPC channel, and no business logic. It does not create a Store_Account, purchase a Code_Signing_Certificate, provision a push project, install a new runtime dependency without approval, or create a PL-015 artifact. Every task that reads a Signing_Material value reads it from an environment variable only, for a throwaway/test credential generated inside the task itself where a signing code path must be exercised (FR-054); no real credential exists at any point in this plan.

Convert the feature design into a series of prompts for a code-generation LLM that will implement each step with incremental progress. Each task builds on earlier tasks, and the final phase wires the new `release/` sources into the existing `mobile`/`desktop` Nx targets and CI jobs so nothing is left orphaned.

### Task type legend

- **REQUIRED**: must be done for PL-014 to be complete.
- **OPTIONAL**: marked with `*` after the checkbox. Property tests and extra edge-case examples. Must not be skipped silently; a skipped optional task is recorded in the checkpoint report.
- **PO-APPROVAL**: needs an explicit Product Owner decision before real use (naming the OD identifier). The task itself proceeds on the documented assumption and fails closed where the design says to.

## Tasks

- [ ] 1. Icon and splash asset generation pipeline (mobile)
  - [ ] 1.1 Create `apps/frontend/mobile/release/assets/generate-icons.mjs` implementing `requiredIconSpecs()`, `requiredSplashSpecs()` (the fixed Android density/adaptive-icon and iOS scale/idiom lists, and the Android/iOS splash lists), `generateIcons(sourcePath, specs)` and `verifyGenerated(specs)` exactly as specified in `design.md`
    - Use the existing placeholder artwork (`android/app/src/main/res/**/ic_launcher*.png`, `ios/App/App/Assets.xcassets`) as the pipeline's initial source asset per assumption A-03/OD-20, until real brand assets arrive
    - Files: `apps/frontend/mobile/release/assets/generate-icons.mjs`, `apps/frontend/mobile/release/assets/source/` (source icon/splash design files)
    - _Requirements: FR-001, FR-002, FR-003, FR-004_
  - [ ]* 1.2 Write property test for missing-file detection
    - **Property 1: Missing-file detection names exactly the missing files**
    - **Validates: Requirements FR-005, FR-050**
  - [ ]* 1.3 Write property test for deterministic generation
    - **Property 2: Icon/splash generation is deterministic**
    - **Validates: Requirements FR-004, NFR-003**
  - [ ] 1.4 Run `generateIcons` against the committed native projects, replacing every placeholder icon and splash file under `android/app/src/main/res/**` and `ios/App/App/Assets.xcassets/**` with the generated output
    - _Requirements: FR-001, FR-002, FR-003_
  - [ ] 1.5 Wire `generateIcons`/`verifyGenerated` into the existing `mobile:smoke` Nx target (or a new `mobile:assets` target it depends on) so a missing or stale asset fails the same way `cap sync` drift already fails
    - _Requirements: FR-005, FR-050_

- [ ] 2. Permission_Set justification and parity check (mobile)
  - [ ] 2.1 Create `apps/frontend/mobile/release/permissions.ts` defining `PermissionEntry`, the `PERMISSION_SET` constant covering every permission/usage-description key the committed `AndroidManifest.xml`/`Info.plist` already declare (per PL-001 task 40.2, assumption A-04), and `diffPermissionSets(declared, documented, required)` exactly as specified in `design.md`
    - Files: `apps/frontend/mobile/release/permissions.ts`, `apps/frontend/mobile/release/permissions.json` (generated or hand-authored serialization of `PERMISSION_SET`)
    - _Requirements: FR-010, FR-011, FR-012, FR-013_
  - [ ]* 2.2 Write property test for permission set-equality diffing
    - **Property 3: Permission set-equality diffing is exact**
    - **Validates: Requirements FR-010, FR-011, FR-012, FR-013, FR-051, PRV-001**
  - [ ] 2.3 Write an example test parsing the committed `AndroidManifest.xml`/`Info.plist` (reusing the regex approach of PL-001's `native-projects.test.ts`/`smoke-check.mjs`) into a `declared` set and asserting it equals `PERMISSION_SET`'s `documented` set today
    - _Requirements: FR-011, FR-051_
  - [ ] 2.4 Wire the permission parity check into the existing `mobile:smoke`/`mobile:lint` Nx target so an undocumented or stale permission fails CI
    - _Requirements: FR-013, FR-051_

- [ ] 3. Production release profiles (mobile and desktop)
  - [ ] 3.1 Create `apps/frontend/mobile/release/release-profile.ts` with `mobileReleaseProfileSchema` (Zod) and `loadMobileReleaseProfile(raw)` exactly as specified in `design.md`, covering camera photo quality, geolocation timeout/maximum age, secure-storage key prefix/synchronize, network request timeout and update channel
    - Files: `apps/frontend/mobile/release/release-profile.ts`
    - _Requirements: FR-020, FR-021, FR-022, FR-024, FR-025, FR-041_
  - [ ] 3.2 Create `apps/frontend/desktop/release/release-profile.ts` with `desktopReleaseProfileSchema` (Zod) and `loadDesktopReleaseProfile(raw)` exactly as specified in `design.md`, covering the minimum acceptable `safeStorage` backend, network request timeout and update channel
    - Files: `apps/frontend/desktop/release/release-profile.ts`
    - _Requirements: FR-022, FR-024, FR-025, FR-040_
  - [ ]* 3.3 Write property test for fail-closed profile loading (mobile)
    - **Property 4: Release profile loading fails closed on any missing or invalid field**
    - **Validates: Requirements FR-025**
  - [ ]* 3.4 Write property test for fail-closed profile loading (desktop)
    - **Property 4: Release profile loading fails closed on any missing or invalid field**
    - **Validates: Requirements FR-025**
  - [ ] 3.5 Write unit tests asserting each individual required field's absence is caught by name (one boundary case per field, complementing 3.3/3.4's broader search)
    - _Requirements: FR-025_

- [ ] 4. Checkpoint — assets, permissions and release profiles complete
  - Run the mobile and desktop unit/property test suites from tasks 1 to 3. Ask the user if questions arise.

- [ ] 5. Unsigned/signed labelling and checksum recording
  - [ ] 5.1 Create `apps/frontend/mobile/scripts/unsigned-label.ts` and `apps/frontend/desktop/release/unsigned-label.ts` implementing `labelRelease(target, hasSigningMaterial)` exactly as specified in `design.md` (duplicated per app, no new shared library, per the design's stated rationale)
    - Files: `apps/frontend/mobile/scripts/unsigned-label.ts`, `apps/frontend/desktop/release/unsigned-label.ts`
    - _Requirements: FR-031, FR-032_
  - [ ]* 5.2 Write property test for labelling exactness and cross-target independence
    - **Property 6: Unsigned/signed labelling is a total, consistent function of signing-material presence**
    - **Validates: Requirements FR-031, FR-032**
  - [ ] 5.3 Create `apps/frontend/desktop/release/checksum.ts` implementing `writeChecksum(path, fs)` exactly as specified in `design.md` (SHA-256, coreutils `sha256sum`-compatible output format)
    - Files: `apps/frontend/desktop/release/checksum.ts`
    - _Requirements: SEC-005_
  - [ ]* 5.4 Write property test for checksum correctness
    - **Property 8: Recorded checksum always equals the artifact's actual digest**
    - **Validates: Requirements SEC-005**
  - [ ] 5.5 Reuse `checksum.ts` for the mobile Release_Asset outputs (AAB/APK, iOS archive) by importing it from `apps/frontend/mobile/scripts/package-release.mjs` (task 7.1), with no duplicated hashing logic
    - _Requirements: SEC-005_

- [ ] 6. Signing material cleanup
  - [ ] 6.1 Create `apps/frontend/desktop/release/cleanup-signing-material.ts` implementing `cleanupSigningMaterial(materials, fs)` exactly as specified in `design.md`, with an injected filesystem interface so no real disk access is needed in tests
    - Files: `apps/frontend/desktop/release/cleanup-signing-material.ts`
    - _Requirements: FR-034_
  - [ ]* 6.2 Write property test for cleanup totality and idempotence
    - **Property 7: Signing-material cleanup is total and idempotent across any failure point**
    - **Validates: Requirements FR-034, FS-005**
  - [ ] 6.3 Reuse `cleanup-signing-material.ts` for the mobile Release_Procedure (decoded Android keystore file, decoded iOS provisioning profile) by importing it from `apps/frontend/mobile/scripts/package-release.mjs` (task 7.1)
    - _Requirements: FR-034_

- [ ] 7. Release packaging scripts (mobile)
  - [ ] 7.1 Create `apps/frontend/mobile/scripts/package-release.mjs`: loads the release profile (task 3.1), verifies generated assets (task 1), checks the permission parity (task 2), resolves `hasSigningMaterial` from the documented Android/iOS environment variable names (task 8.1/8.2), calls `labelRelease` (task 5.1), runs the Android `bundleRelease`/`assembleRelease` Gradle task or the iOS archive/export step, writes a checksum (task 5.3/5.5) and runs cleanup (task 6.1/6.3) in a `finally` block regardless of success or failure
    - Files: `apps/frontend/mobile/scripts/package-release.mjs`
    - _Requirements: FR-030, FR-031, FR-032, FR-034, FR-036, FR-037_
  - [ ] 7.2 Define the Android release Gradle build type (producing an `.aab` by default per FR-037/OD-14) and document the alternative universal-APK Gradle task, reusing the existing committed `android` project with no second native project tree
    - _Requirements: FR-036, FR-037_
  - [ ] 7.3 Define the iOS release scheme and `ExportOptions.plist` template (values read from environment variables only, no team ID or provisioning profile UUID committed), reusing the existing committed `ios` project
    - _Requirements: FR-036_
  - [ ] 7.4 Write an example test asserting the Android release task produces an `.aab` by default and that the documented alternative command produces a `.apk`, and that no second native project directory is created
    - _Requirements: FR-036, FR-037_
  - [ ]* 7.5 Write an example test asserting `package-release.mjs`'s `finally`-block cleanup call happens even when the packaging step itself throws (using a fake packaging function that always throws)
    - _Requirements: FR-034, FS-005_

- [ ] 8. Signing documentation (no values, every variable name only)
  - [ ] 8.1 Write `apps/frontend/mobile/release/android-signing.md`: the keystore path, key-alias and password environment variable names, and the exact Gradle `signingConfigs` block that reads them, with no value ever written in the file
    - _Requirements: FR-033_
  - [ ] 8.2 Write `apps/frontend/mobile/release/ios-signing.md`: the distribution-certificate, provisioning-profile and team-ID environment variable names and the `ExportOptions.plist` fields they populate, with no value ever written in the file
    - _Requirements: FR-033_
  - [ ] 8.3 Write `apps/frontend/desktop/release/windows-signing.md`: the Authenticode certificate or cloud-HSM-signing environment variable names electron-builder's signing tool reads (OD-18, undecided which), with no value ever written in the file
    - _Requirements: FR-033_
  - [ ] 8.4 Write `apps/frontend/desktop/release/macos-signing.md`: the Developer ID identity and Apple notarization API-key environment variable names (OD-19, undecided), with no value ever written in the file
    - _Requirements: FR-033_
  - [ ] 8.5 Write a doc/script consistency test (`tools/scripts/release-signing-docs.test.mjs` or similar) asserting every environment variable name mentioned in each `*-signing.md` file is referenced by the corresponding build script (`package-release.mjs` for mobile, `electron-builder.config.cjs` for desktop)
    - _Requirements: FR-033_

- [ ] 9. Checkpoint — packaging scripts and signing documentation complete
  - Run the tests from tasks 5 to 8. Ask the user if questions arise.

- [ ] 10. Desktop signing-field parity and update channel
  - [ ] 10.1 Create `tools/scripts/release-signing-config.test.mjs` (new, following the existing `apps/frontend/desktop/scripts/builder-config.test.mjs` pattern) that generates arbitrary combinations of present/absent/malformed Windows and macOS signing environment variables and asserts the security-relevant fields of the resulting `electron-builder.config.cjs` object (`electronFuses`, `win`/`mac` non-signing flags) are unchanged from the unsigned baseline
    - Files: `tools/scripts/release-signing-config.test.mjs`
    - _Requirements: SEC-003, SEC-004_
  - [ ]* 10.2 Write property test for security-field parity
    - **Property 9: Security-relevant packaging fields are identical whether or not signing is configured**
    - **Validates: Requirements SEC-003, SEC-004**
  - [ ] 10.3 Extend `apps/frontend/desktop/src/main/auto-update.ts`'s `AutoUpdateCheckResult` with the `channel` field and `createDisabledAutoUpdater(channel)`'s new parameter, exactly as specified in `design.md`, with no change to `enabled`, `getStatus()` or the never-contacts-a-server behavior
    - Files: `apps/frontend/desktop/src/main/auto-update.ts` (PL-001 file, extended)
    - _Requirements: FR-040_
  - [ ]* 10.4 Write property test for update-channel pass-through
    - **Property 10: Update channel value passes through the disabled auto-updater unchanged**
    - **Validates: Requirements FR-040, FR-041**
  - [ ] 10.5 Update `apps/frontend/desktop/src/main/main.ts`'s `createDisabledAutoUpdater()` call site to pass the channel name from `loadDesktopReleaseProfile` (task 3.2), and add the equivalent `updateChannel` field to the mobile `release-profile.ts` output consumed by `package-release.mjs` (task 7.1) for FR-041's traceability record
    - Files: `apps/frontend/desktop/src/main/main.ts` (PL-001 file, extended)
    - _Requirements: FR-040, FR-041_

- [ ] 11. Secret-scan extension for Signing_Material patterns
  - [ ] 11.1 Extend `tools/scripts/frontend-secret-scan.mjs`'s pattern list with any Signing_Material file type not already covered by the existing `.gitignore`-derived patterns (confirm keystore, `.p12`, `.mobileprovision`, push-provider config and Windows/macOS certificate/notarization file extensions are all present; add any missing one)
    - Files: `tools/scripts/frontend-secret-scan.mjs` (PL-001 file, extended)
    - _Requirements: FR-030, FR-052, SEC-001, SEC-002_
  - [ ]* 11.2 Write property test for scanner exactness
    - **Property 5: Signing-material pattern scanning is exact**
    - **Validates: Requirements FR-030, FR-052, SEC-001, SEC-002, PRV-003**
  - [ ] 11.3 Extend `tools/scripts/frontend-secret-scan.test.mjs`/`ci-no-secrets.test.mjs` with example-based regression cases confirming today's repository tree contains none of the newly added patterns
    - _Requirements: FS-006_
  - [ ] 11.4 Run `pnpm scan:frontend-secrets` against `apps/frontend/mobile/release/*.md` and `apps/frontend/desktop/release/*.md` (the signing documentation from task 8) to confirm no example value resembling a real credential was accidentally written
    - _Requirements: PRV-003_

- [ ] 12. Checkpoint — signing safety and update channel complete
  - Run the tests from tasks 10 and 11. Ask the user if questions arise.

- [ ] 13. Push readiness and network handling regression confirmation
  - [ ] 13.1 Re-run PL-001's existing `CapacitorPushReadiness` unit tests against the task 3.1 release profile's parameters, confirming `register()` still resolves to `unavailable`/`failed` rather than throwing, with no push-provider configuration file present
    - _Requirements: FR-023, PRV-002_
  - [ ] 13.2 Write an example test confirming no `google-services.json` or `GoogleService-Info.plist` exists anywhere under the committed `android`/`ios` projects after task 1's asset regeneration
    - _Requirements: FR-023_
  - [ ] 13.3 Confirm the mobile and desktop `NetworkStatusPort`/`API_Client` timeout and retry values read from the task 3.1/3.2 release profiles are the values threaded into the production build (capacitor config / electron main), with no PL-001 development default silently retained
    - _Requirements: FR-024_

- [ ] 14. CI wiring: Unsigned_Build path and fake-credential signed-path exercise
  - [ ] 14.1 Extend `.github/workflows/ci.yml`'s `frontend-platform` job (or add a sibling job) to run the mobile `generateIcons`/`verifyGenerated`/permission-parity checks (tasks 1, 2) and the new unit/property test files from tasks 1–11 via the existing `nx affected` or `nx run` invocations
    - _Requirements: FR-050, FR-051, FR-053_
  - [ ] 14.2 Add an Android Unsigned_Build CI step (`bundleRelease`/`assembleRelease` with no `KEYSTORE_*` environment variable set) asserting `package-release.mjs` labels the output unsigned, reusing the existing job's Node/pnpm setup
    - _Requirements: FR-031, FR-053_
  - [ ] 14.3 Add an iOS Unsigned_Build CI step on a macOS runner (reusing `desktop-unpacked.yml`'s existing `macos-latest` precedent) producing an unsigned Xcode archive with no distribution certificate configured
    - _Requirements: FR-031, FR-053_
  - [ ] 14.4 Add a CI job variant that generates a throwaway, obviously-not-real self-signed Windows certificate and a throwaway Android debug keystore entirely inside the job (never committed, never a secret), sets the corresponding environment variables, and asserts the signed-labelling branch of `labelRelease`/`package-release.mjs` is exercised, with the resulting artifact neither uploaded nor published anywhere
    - _Requirements: FR-054_
  - [ ] 14.5 Extend `tools/scripts/ci-no-secrets.test.mjs`'s workflow assertions to cover the new CI steps from tasks 14.2–14.4, confirming none of them reads a `secrets.*`/`vars.*` reference
    - _Requirements: SEC-001, SEC-002_

- [ ] 15. Final checkpoint — completion gate
  - Ensure all tests pass, ask the user if questions arise. Run format, lint, strict typecheck, unit and property test suites for `apps/frontend/mobile` and `apps/frontend/desktop`, the extended secret scan, the extended `ci-no-secrets` check, and the Nx build for both projects. Report the actual output. Do not merge with a failing secret-scan, permission-parity, or security-field-parity test.

## Completion criteria

PL-014 is complete only when all of the following hold. This file marks no task complete. The implementing agent marks tasks as work lands.

1. Every REQUIRED task is done and its tests pass with output reported (never assumed).
2. Every acceptance criterion FR-001 to FR-055, NFR-001 to NFR-004, SEC-001 to SEC-005 and PRV-001 to PRV-003 maps to at least one passing test (see the traceability table).
3. Every PO-APPROVAL-adjacent open decision (OD-11 through OD-20) either has a recorded Product Owner decision, or the dependent capability demonstrably stays on its documented fail-closed/Unsigned_Build path and the open decision is listed in the final report.
4. No Store_Account was created, no Code_Signing_Certificate or real Signing_Material value was purchased, generated for real use, or committed, and no cloud resource was provisioned.
5. The secret scan, the security-field-parity test and the permission-parity test pass.
6. Optional tasks left undone are listed in the final report.

## Notes

- Tasks marked `*` are optional. Property tests use `fast-check` (already a workspace dependency), at least 100 iterations, and a tag comment of the form `// Feature: pl-014-mobile-desktop-packaging, Property N: <title>`.
- No task installs a new runtime dependency without a recorded Product Owner approval; the scripts in this plan use only Node's built-in `crypto`/`fs` modules, the already-installed `zod`, and the platform's own CLI tools (Gradle wrapper, `xcodebuild`, electron-builder), all already present from PL-001.
- Reference documents: `docs/architecture/adr/0004-angular-cross-platform-packaging.md` and `docs/architecture/adr/0010-electron-capacitor-security-baseline.md` (both Proposed), and PL-001's `apps/frontend/mobile/README.md`/`design.md` for the existing Signing_Material placeholder conventions this spec fills in.

## Acceptance criteria traceability

| Criterion | Verified by |
|---|---|
| FR-001, FR-002, FR-003 | 1.1, 1.4 |
| FR-004 | 1.1, 1.3 |
| FR-005 | 1.2, 1.5 |
| FR-010, FR-011, FR-012 | 2.1, 2.3 |
| FR-013 | 2.2, 2.4 |
| FR-020, FR-021, FR-022 | 3.1, 3.2 |
| FR-023 | 13.1, 13.2 |
| FR-024 | 3.1, 3.2, 13.3 |
| FR-025 | 3.3, 3.4, 3.5 |
| FR-030 | 11.1, 11.2 |
| FR-031, FR-032 | 5.1, 5.2, 7.1, 14.2, 14.3 |
| FR-033 | 8.1, 8.2, 8.3, 8.4, 8.5 |
| FR-034 | 6.1, 6.2, 6.3, 7.5 |
| FR-035 | 10.1 (regression of existing PL-001 `builder-config.test.mjs`) |
| FR-036, FR-037 | 7.2, 7.3, 7.4 |
| FR-040, FR-041 | 10.3, 10.4, 10.5 |
| FR-050 | 1.2, 1.5 |
| FR-051 | 2.2, 2.3, 2.4 |
| FR-052 | 11.1, 11.2 |
| FR-053 | 14.1, 14.2, 14.3 |
| FR-054 | 14.4 |
| FR-055 | 6.2 |
| NFR-001, NFR-002 | 1.1, 2.1, 3.1, 3.2 (structural, enforced by existing lint/tsconfig) |
| NFR-003 | 1.3 |
| NFR-004 | 14.1 |
| SEC-001, SEC-002 | 11.1, 11.2, 14.5 |
| SEC-003, SEC-004 | 10.1, 10.2 |
| SEC-005 | 5.3, 5.4, 5.5 |
| PRV-001 | 2.2 |
| PRV-002 | 13.1 |
| PRV-003 | 11.2, 11.4 |

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "2.1", "3.1", "3.2", "5.3", "6.1"] },
    { "id": 1, "tasks": ["1.2", "1.3", "2.2", "2.3", "3.3", "3.4", "5.4", "6.2"] },
    { "id": 2, "tasks": ["1.4", "2.4", "3.5"] },
    { "id": 3, "tasks": ["1.5"] },
    { "id": 4, "tasks": ["4"] },
    { "id": 5, "tasks": ["5.1", "10.3"] },
    { "id": 6, "tasks": ["5.2", "5.5", "6.3", "10.4", "10.5"] },
    { "id": 7, "tasks": ["7.1"] },
    { "id": 8, "tasks": ["7.2", "7.3", "8.1", "8.2", "8.3", "8.4", "11.1"] },
    { "id": 9, "tasks": ["7.4", "7.5", "8.5", "11.2", "11.3"] },
    { "id": 10, "tasks": ["11.4"] },
    { "id": 11, "tasks": ["9"] },
    { "id": 12, "tasks": ["10.1"] },
    { "id": 13, "tasks": ["10.2"] },
    { "id": 14, "tasks": ["12"] },
    { "id": 15, "tasks": ["13.1", "13.2", "13.3"] },
    { "id": 16, "tasks": ["14.1"] },
    { "id": 17, "tasks": ["14.2", "14.3", "14.4"] },
    { "id": 18, "tasks": ["14.5"] },
    { "id": 19, "tasks": ["15"] }
  ]
}
```
