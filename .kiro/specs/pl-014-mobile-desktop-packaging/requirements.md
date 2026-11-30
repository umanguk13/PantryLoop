# Requirements Document

## Introduction

PL-014 delivers release packaging for the two native wrappers PL-001 already built: the Capacitor (Android/iOS) wrapper at `apps/frontend/mobile` and the Electron (Windows/macOS/Linux) wrapper at `apps/frontend/desktop`. PL-001 delivered the committed `android`/`ios` native projects, the Capacitor security baseline (no `server.url`, no cleartext traffic, `allowBackup=false`), the Electron main/renderer separation (`contextIsolation`, no `nodeIntegration`, sandboxed windows), the preload `Bridge` with a closed IPC allowlist, unsigned local package targets (NSIS, dmg/zip, AppImage/deb) and a disabled auto-update port. PL-014 does not rebuild any of that. It adds what PL-001 explicitly deferred: production-grade icons and splash screens, the native permission set reviewed against the adapters actually shipped by that time, camera/location/secure-storage/push/network production configuration, a documented build-and-sign procedure that reads signing material from a secret store at release time and commits none of it, release packaging (signed where certificates exist, otherwise clearly labelled unsigned), and platform test coverage for all of the above. Store accounts, signing certificates, notarization credentials and update-channel infrastructure are not provisioned by this spec; they are open decisions for the Product Owner.

Status: DRAFT, waiting for Product Owner review. Items that need a Product Owner decision proceed on a documented assumption (section "Assumptions") and are listed in "Open decisions for Product Owner". No undecided value from `business-rules.md` ("Not decided yet") is invented in this document.

Depends on `.kiro/specs/pl-001-frontend-foundation` (Capacitor wrapper, Electron main/preload/IPC, electron-builder configuration, CI platform job) and ADR-0004 (Angular cross-platform packaging) and ADR-0010 (Electron/Capacitor security baseline). This spec does not depend on and does not modify any backend service spec.

ID namespaces in this document are local to PL-014: `FR` functional, `NFR` non-functional, `SEC` security, `PRV` privacy, `API` not applicable (no API surface), `FS` failure scenario, `A` assumption, `OD` open decision, `AC` acceptance criterion. IDs are stable and are never renumbered or reused.

## Glossary

- **Mobile_Wrapper**: The Capacitor project at `apps/frontend/mobile`, including the committed `android` and `ios` native projects, delivered by PL-001.
- **Desktop_Wrapper**: The Electron project at `apps/frontend/desktop`, including `src/main`, `src/preload` and `electron-builder.config.cjs`, delivered by PL-001.
- **Release_Asset**: A build artifact intended for distribution outside CI's own validation: an Android App Bundle or APK, an iOS archive (`.ipa` or Xcode archive), a signed or unsigned Windows NSIS installer, a macOS dmg/zip, or a Linux AppImage/deb.
- **Signing_Material**: Any credential or key used to sign or notarize a Release_Asset: an Android keystore and its passwords, an iOS distribution certificate and provisioning profile, a Windows code-signing certificate or cloud-HSM credential, an Apple notarization API key, or a push-provider service-account file.
- **Secret_Store**: The CI platform's own encrypted secret mechanism (for example GitHub Actions repository or environment secrets), the only place Signing_Material may live outside a release engineer's local machine. PL-014 does not provision a Secret_Store; it documents how a build consumes one.
- **Release_Profile**: A named, versioned configuration (app icon set, splash asset set, native permission list, bundle identifier, version code/name) used to produce a Release_Asset, distinct from the PL-001 development/debug configuration.
- **Icon_Set**: The platform-specific set of app icon raster/vector assets at every density or scale a store listing or OS requires.
- **Splash_Asset_Set**: The platform-specific set of launch-screen assets (Android splash densities, iOS launch storyboard images) shown while the Mobile_Wrapper's WebView initializes.
- **Permission_Set**: The minimal list of native OS permissions (Android `uses-permission`, iOS usage-description keys) a Release_Profile declares, derived from the Platform_Ports actually implemented at release time (`libs/frontend/core/platform`).
- **Push_Readiness**: The client-side state of being able to register for push notifications (permission granted, token obtainable) without PL-014 implementing or operating a push provider, per PL-001 Requirement 24.8 and the `PushReadinessPort`.
- **Network_Handling**: Client behavior under connectivity loss, slow connections and backgrounding, reusing the `NetworkStatusPort` and `API_Client` retry/timeout behavior PL-001 delivered, configured for the production Release_Profile.
- **Update_Channel**: The named stream (for example `stable`, `beta`) a packaged build would report itself as belonging to, consumed by a future auto-update implementation. PL-014 defines the channel name field only; it does not implement or operate an update server.
- **Store_Account**: A registered developer account with Google Play, the Apple Developer Program, or an equivalent distribution channel, required to publish a Release_Asset to that store. Not created by this spec.
- **Code_Signing_Certificate**: A Windows Authenticode certificate (or cloud-HSM-backed signing credential) or a macOS Developer ID / Apple Distribution certificate used to sign a Release_Asset so the target OS does not show an untrusted-publisher warning.
- **Notarization**: Apple's post-signing verification service for macOS and iOS Release_Assets, required before a macOS Release_Asset runs without a Gatekeeper warning on a machine other than the signer's own.
- **Release_Procedure**: The documented, versioned sequence a release engineer or a CI job follows to produce a Release_Asset: fetch Signing_Material from the Secret_Store, inject it into the build environment, run the packaging command, remove the material from the runner, and record the resulting artifact's checksum.
- **CI_Pipeline**: The existing GitHub Actions workflows (`ci.yml`, `desktop-unpacked.yml`) extended, not replaced, by this spec.
- **Platform_Test_Suite**: The set of automated checks (Capacitor smoke tests, Electron packaged-binary and Playwright smoke tests, icon/splash/permission presence tests, secret-scan extensions) that verify a Release_Profile and its Release_Asset without requiring a real Signing_Material value.
- **Unsigned_Build**: A Release_Asset produced without a Code_Signing_Certificate, explicitly labelled as unsigned in its filename or an accompanying manifest, matching PL-001's existing unsigned local package behavior.
- **Secure_Storage_Port**: The `SecureStoragePort` from `libs/frontend/core/platform`, already implemented in PL-001 for web, Capacitor (`@aparajita/capacitor-secure-storage`) and Electron (`safeStorage`). PL-014 configures its production parameters; it does not re-implement the port.

## Requirements

### Objective

Make the Mobile_Wrapper and Desktop_Wrapper ready for a real release — correct store-facing assets, a minimal and justified Permission_Set, a documented and auditable Release_Procedure that never commits Signing_Material, and automated tests that catch a packaging or privacy regression — without provisioning any store account, certificate, push project or update server, and without changing the shared Angular application, its business logic, or any backend service.

### Business context

PantryLoop's technology baseline requires Capacitor for Android/iOS and Electron for Windows/macOS/Linux, both wrapping the same Angular renderer with no separate business logic per platform (`tech.md`, `structure.md`). PL-001 proved the security and architecture baseline (ADR-0010) and explicitly deferred store publishing, code signing, notarization, update servers, push provider selection and mobile/desktop release builds to PL-014 (`pl-001-frontend-foundation/requirements.md`, Out of scope). The launch context is India-first, Gujarat-first, demo in Ahmedabad; no real store listing or production signing exists yet, and this spec does not create one. It prepares the mechanism so that providing real Signing_Material later is a configuration step, not a redesign.

### Scope

In PL-014:

- Capacitor production Release_Profile: Icon_Set and Splash_Asset_Set for Android and iOS replacing PL-001's placeholder icons, reviewed against each platform's density/scale requirements.
- Review and (if needed) narrowing of the committed Android `AndroidManifest.xml` and iOS `Info.plist` Permission_Set to exactly what the Platform_Ports implemented as of this spec require (camera, location, network, push-permission request), with a documented justification per permission.
- Camera, location, Secure_Storage_Port, Push_Readiness and Network_Handling production configuration: confirming/adjusting the existing adapters' production-relevant parameters (for example photo quality, location accuracy/timeout, secure-storage key prefix and keychain accessibility, push registration timeout and the absence of a committed push-provider configuration file, network retry/timeout bounds) for a release build, with no change to the adapters' public Platform_Port contracts.
- A documented Release_Procedure for Android (keystore-based signing), iOS (certificate/provisioning-profile-based signing and notarization-adjacent steps Apple requires), Windows (Authenticode or cloud-HSM-based signing) and macOS (Developer ID signing and notarization), each reading Signing_Material only from a Secret_Store at build time and never committing it, consistent with the placeholders already named in `apps/frontend/mobile/README.md` and ADR-0010 section 7.
- Release packaging: CI and local commands that produce a labelled Unsigned_Build when no Signing_Material is configured, and a signed Release_Asset when it is, for all five target outputs (Android AAB/APK, iOS archive, Windows NSIS, macOS dmg/zip, Linux AppImage/deb).
- An Update_Channel field threaded through the existing disabled `AutoUpdatePort` and electron-builder configuration as an inert, versioned value, with no update server contacted (continuing PL-001's Requirement 28.4 behavior).
- Platform_Test_Suite additions: automated checks for Icon_Set/Splash_Asset_Set presence and dimensions, Permission_Set minimality, Release_Procedure secret-handling (no committed credential, no credential logged), and extension of the existing Capacitor smoke check and Electron packaged-binary/Playwright smoke tests to cover the new Release_Profile.
- Documentation of exactly where each Signing_Material value is supplied, consistent with the existing `.gitignore` patterns (`*.jks`, `*.keystore`, `*.p12`, `*.mobileprovision`, `google-services.json`, `GoogleService-Info.plist`, and so on) and the existing `pnpm scan:frontend-secrets` / `ci-no-secrets.test.mjs` checks, extended where a new artifact type needs a new pattern.

### Out of scope

- Any change to the shared Angular application, `libs/frontend/**` business logic, or any backend service. PL-014 touches only `apps/frontend/mobile`, `apps/frontend/desktop` and their CI jobs.
- Creating or registering a Store_Account with Google Play, the Apple Developer Program, or any equivalent. No such account is provisioned, and no store listing metadata (screenshots, descriptions, privacy-policy URL submission) is authored by this spec.
- Purchasing, generating or storing a real Code_Signing_Certificate, Android keystore, iOS provisioning profile, Apple notarization credential or push-provider project (Firebase/APNs). PL-014 defines where each value is read from; it supplies none of them.
- Operating an update server or implementing a non-disabled `AutoUpdatePort`. The port stays disabled; only the channel-name field is added.
- Implementing a `ChannelSender` for push, email, WhatsApp or SMS (PL-009 scope). PL-014 only confirms the client can reach `Push_Readiness`'s `register()` call path in a release build; it registers with no provider because none is configured.
- Provisioning any cloud resource, installing a new runtime dependency without Product Owner approval, or creating any PL-015 (deployment) artifact.
- Any backend service change, migration, or API contract change.
- Performance tuning, bundle-size budgets or Core Web Vitals work beyond what PL-001 already defined (OD-F13).
- Real localization content, translator review, or UI design changes.
- Government ID verification, food-safety claims, payments, or any other business-rules-locked out-of-Phase-1 item.

### Actors

- **Release engineer**: A person who runs the Release_Procedure locally or triggers the signed-release CI workflow, supplying Signing_Material from their own access to the Secret_Store.
- **CI_Pipeline**: Runs the Platform_Test_Suite on every change and the Unsigned_Build path without any Signing_Material.
- **Product Owner**: Decides the open decisions below (store account creation, which Code_Signing_Certificate to buy, push provider selection, Update_Channel policy).

### Functional requirements

#### Capacitor Icon_Set and Splash_Asset_Set

- FR-001. THE Mobile_Wrapper SHALL provide an Android Icon_Set covering every density bucket Android's adaptive-icon format requires (`mdpi` through `xxxhdpi`, plus the anydpi-v26 adaptive layers) and SHALL replace the PL-001 placeholder icon files.
- FR-002. THE Mobile_Wrapper SHALL provide an iOS Icon_Set covering every scale and idiom Xcode's asset catalog requires for the App Store and SHALL replace the PL-001 placeholder icon file.
- FR-003. THE Mobile_Wrapper SHALL provide an Android Splash_Asset_Set covering every density and both portrait and landscape orientations, and an iOS Splash_Asset_Set covering the launch-storyboard image set, and SHALL replace the PL-001 placeholder splash files.
- FR-004. THE Mobile_Wrapper SHALL source every Icon_Set and Splash_Asset_Set file from a single versioned design asset recorded in the Release_Profile, so that a brand-asset update (OD-F15 from PL-001, still unresolved) touches one input and regenerates every derived file through a documented command.
- FR-005. IF an Icon_Set or Splash_Asset_Set file is missing for a density, scale or orientation a target platform requires, THEN THE Platform_Test_Suite SHALL fail the Capacitor packaging task with a stable message naming the missing file.

#### Native permissions

- FR-010. THE Mobile_Wrapper SHALL declare in `AndroidManifest.xml` and `Info.plist` only the permissions and usage-description keys that a Platform_Port implementation registered in `libs/frontend/core/platform` at release time actually calls, with no speculative or forward-looking permission.
- FR-011. THE Mobile_Wrapper SHALL document, for every declared Android permission and iOS usage-description key, which Platform_Port and which user-facing feature requires it.
- FR-012. WHEN a Platform_Port implementation that required a permission is removed or replaced with one that does not need it, THE Release_Procedure SHALL remove the now-unused permission declaration in the same change.
- FR-013. THE Platform_Test_Suite SHALL fail WHEN the committed Android manifest or iOS property list declares a permission or usage-description key absent from the documented justification list of FR-011.

#### Camera, location, secure storage, push readiness and network handling

- FR-020. THE Mobile_Wrapper's production Release_Profile SHALL set the native camera adapter's photo quality, orientation-correction and gallery-save parameters to the values the Release_Profile specifies, with no change to the `CameraPort` contract PL-001 defined.
- FR-021. THE Mobile_Wrapper's production Release_Profile SHALL set the native geolocation adapter's accuracy and timeout parameters to the values the Release_Profile specifies, with no change to the `GeolocationPort` contract PL-001 defined.
- FR-022. THE Mobile_Wrapper and Desktop_Wrapper SHALL set the Secure_Storage_Port's platform-specific production parameters (Capacitor key prefix, keychain accessibility level, iCloud synchronization; Electron `safeStorage` backend acceptance) explicitly in the Release_Profile, with no change to the `SecureStoragePort` contract PL-001 defined.
- FR-023. THE Mobile_Wrapper's production Release_Profile SHALL confirm no push-provider configuration file (`google-services.json`, `GoogleService-Info.plist`) is present in the committed native projects, and `Push_Readiness`'s `register()` SHALL continue to resolve to an unavailable or failed outcome rather than throwing, consistent with PL-001's `CapacitorPushReadiness` behavior.
- FR-024. THE Mobile_Wrapper and Desktop_Wrapper production Release_Profile SHALL set the `NetworkStatusPort`-driven offline banner and the `API_Client`'s request timeout, retry and concurrency bounds to the values the Release_Profile specifies, with no change to the port or client contracts PL-001 defined.
- FR-025. IF a production Release_Profile parameter from FR-020 through FR-024 is absent, THEN THE build SHALL fail rather than silently falling back to the PL-001 development default.

#### Build, signing and release packaging

- FR-030. THE Release_Procedure SHALL read every Signing_Material value from environment variables populated by the Secret_Store at build time, and SHALL commit no Signing_Material value, no placeholder resembling a real value, and no Signing_Material to any build log.
- FR-031. WHEN a build runs with no Signing_Material configured, THE Release_Procedure SHALL produce an Unsigned_Build labelled as unsigned in its filename or an accompanying manifest, matching the existing PL-001 unsigned-local-package behavior for Windows, macOS and Linux and extending the same labelling convention to Android and iOS outputs.
- FR-032. WHEN a build runs with Signing_Material configured for a given target, THE Release_Procedure SHALL produce a signed Release_Asset for that target and SHALL leave every other target's output unaffected.
- FR-033. THE Release_Procedure SHALL document, for Android, the keystore and key-alias environment variable names and the Gradle signing-config wiring; for iOS, the distribution certificate, provisioning profile and `ExportOptions.plist` team/method wiring; for Windows, the Authenticode certificate or cloud-HSM environment variable names electron-builder's signing tool reads; and for macOS, the Developer ID identity and Apple notarization API-key environment variable names, with no value supplied by this spec.
- FR-034. THE Release_Procedure SHALL remove any Signing_Material written to a CI runner's filesystem (for example a decoded keystore file) at the end of the job that used it, whether the job succeeded or failed.
- FR-035. THE Desktop_Wrapper's electron-builder configuration SHALL continue to define unsigned local package targets as its default and SHALL apply signing only when the corresponding environment variable is present, consistent with the existing `electron-builder.config.cjs` pattern (`Boolean(process.env.CSC_LINK)`, `process.env.CSC_NAME || null`).
- FR-036. THE Mobile_Wrapper SHALL define an Android release Gradle build type and an iOS release scheme that produce an AAB (or APK, per FR-037's decision) and an Xcode archive respectively, reusing the existing `nx run mobile:smoke`-validated native projects without introducing a second native project tree.
- FR-037. WHERE the Product Owner has not yet decided between an Android App Bundle and a universal APK for initial distribution (OD-14), THE Release_Procedure SHALL produce the App Bundle as the default output, because Google Play requires it for new apps, and SHALL document the universal-APK command as a documented alternative.

#### Update channel readiness

- FR-040. THE Desktop_Wrapper's `AutoUpdatePort` SHALL accept a configured Update_Channel name as an inert field on its disabled status result, and SHALL continue to contact no update server, consistent with PL-001 Requirement 28.4.
- FR-041. THE Mobile_Wrapper's Release_Profile SHALL record an Update_Channel name alongside the Android `versionCode`/`versionName` and iOS `CFBundleVersion`/`CFBundleShortVersionString` for traceability, with no in-app update mechanism implemented.

#### Platform testing

- FR-050. THE Platform_Test_Suite SHALL verify every Icon_Set and Splash_Asset_Set file referenced by FR-001 through FR-003 exists at the expected path and has the expected pixel dimensions for its density, scale or orientation.
- FR-051. THE Platform_Test_Suite SHALL verify the committed Android manifest and iOS property list declare exactly the permissions and usage-description keys documented under FR-011, failing on any undeclared-but-required or declared-but-undocumented entry.
- FR-052. THE Platform_Test_Suite SHALL verify that no file matching a Signing_Material pattern (keystore, certificate, provisioning profile, push-provider configuration) is present in the committed repository tree, extending the existing secret-scan patterns where FR-030 introduces a new file type.
- FR-053. THE Platform_Test_Suite SHALL run the Unsigned_Build path for Android, iOS (where a macOS runner is available), Windows, macOS and Linux in CI on every change to `apps/frontend/mobile`, `apps/frontend/desktop` or this spec's own files, extending the existing `frontend-platform` and `desktop-unpacked` CI jobs rather than replacing them.
- FR-054. THE Platform_Test_Suite SHALL verify that a build run with a fake, test-only Signing_Material value (never a real credential) exercises the signed code path without producing a Release_Asset that is uploaded or published anywhere.
- FR-055. THE Platform_Test_Suite SHALL verify that FR-034's cleanup runs by asserting, after a simulated signing job, that no decoded Signing_Material file remains on the simulated runner filesystem.

### Non-functional requirements

- NFR-001. THE Release_Procedure's documentation and scripts SHALL compile and run under the workspace's existing TypeScript strict configuration and Node version pin, with no new runtime dependency installed without Product Owner approval (`tech.md`).
- NFR-002. THE Mobile_Wrapper and Desktop_Wrapper SHALL remain free of business logic and of any Angular-specific or backend-specific import, consistent with PL-001 Requirements 25.1 and 26.8.
- NFR-003. THE icon and splash asset generation command SHALL be deterministic: running it twice from the same source asset and the same tool version SHALL produce byte-identical output files.
- NFR-004. THE Release_Procedure SHALL complete the Unsigned_Build path for each target within the existing CI job timeout budgets (`ci.yml`'s `frontend-platform` job and `desktop-unpacked.yml`), without requiring a new budget increase beyond what adding the Android/iOS build steps needs.

### Security requirements

- SEC-001. THE Release_Procedure SHALL NOT read a Signing_Material value from a hardcoded default, a committed file, or an unencrypted environment file; every value SHALL come from the Secret_Store at build time only.
- SEC-002. THE Release_Procedure SHALL mask every Signing_Material value in CI logs, using the CI platform's own secret-masking mechanism, and SHALL NOT print, echo or write a Signing_Material value to a log file, artifact, or test report.
- SEC-003. THE Desktop_Wrapper's production Release_Profile SHALL continue to enable the Electron fuses PL-001 enabled (`OnlyLoadAppFromAsar`, `EnableEmbeddedAsarIntegrityValidation`) and keep `RunAsNode`, `EnableNodeOptionsEnvironmentVariable` and `EnableNodeCliInspectArguments` disabled in every signed and unsigned Release_Asset, with no release-specific relaxation.
- SEC-004. THE Mobile_Wrapper's production Release_Profile SHALL keep `android:allowBackup="false"`, `android:usesCleartextTraffic="false"` and iOS App Transport Security enabled (no arbitrary-loads exception), with no release-specific relaxation, consistent with PL-001 Requirements 25.4 and 25.5.
- SEC-005. THE Release_Procedure SHALL verify the checksum (SHA-256) of a produced Release_Asset and record it in the build output, so a release engineer can confirm an artifact was not altered in transit.

### Privacy requirements

- PRV-001. THE Mobile_Wrapper's production Release_Profile SHALL request only the Permission_Set documented under FR-011, and SHALL present the existing PL-001 rationale-dialog flow before any OS permission prompt, with no new permission-flow behavior introduced by this spec.
- PRV-002. THE Push_Readiness configuration SHALL continue to carry only opaque identifiers in any notification payload handling and SHALL contain no Private_Data, consistent with PL-001 Requirement 24.8.
- PRV-003. THE Release_Procedure's documentation and any build script SHALL contain no example, placeholder or test value that resembles a real Signing_Material credential, to avoid confusion with an actual secret during a later audit.

### Failure scenarios

| ID | Scenario | Stable outcome |
|---|---|---|
| FS-001 | Icon_Set or Splash_Asset_Set file missing for a required density/scale | Packaging task fails with a message naming the missing file (FR-005) |
| FS-002 | Committed manifest/plist declares an undocumented permission | Platform_Test_Suite fails (FR-013, FR-051) |
| FS-003 | Build runs with no Signing_Material configured | Unsigned_Build produced and labelled (FR-031) |
| FS-004 | Signing_Material configured only for some targets | Only those targets produce a signed Release_Asset; others remain unsigned (FR-032) |
| FS-005 | CI job that decoded a keystore or certificate file fails mid-build | Cleanup step still removes the decoded file (FR-034, FS-005 verified by FR-055) |
| FS-006 | A new file type introduced by a future Signing_Material need is accidentally committed | Secret scan fails the build (FR-052) |
| FS-007 | Production Release_Profile parameter (camera, geolocation, secure storage, network) left unset | Build fails rather than silently using the development default (FR-025) |

### Dependencies

- PL-001 (`apps/frontend/mobile`, `apps/frontend/desktop`, `libs/frontend/core/platform`, electron-builder configuration, existing CI jobs `frontend-platform` and `desktop-unpacked`). PL-014 extends these; it does not re-implement the Platform_Ports, the IPC bridge, or the security baseline.
- ADR-0004 (Angular cross-platform packaging) and ADR-0010 (Electron/Capacitor security baseline), both Proposed.
- The existing secret-scan tooling (`pnpm scan:frontend-secrets`, `tools/scripts/frontend-secret-scan.mjs`, `tools/scripts/ci-no-secrets.test.mjs`) and `.gitignore` Signing_Material patterns.

### Assumptions

- A-01. No Store_Account exists yet for Google Play or the Apple Developer Program. The Release_Procedure is written so it works the first time a real account and certificate are supplied, without a redesign (OD-11, OD-12).
- A-02. A GitHub Actions repository or environment secret is the Secret_Store, consistent with the `CI_Pipeline` already in use (`.github/workflows/ci.yml`, `desktop-unpacked.yml`). A different Secret_Store (a dedicated vault) is a later decision and does not change the environment-variable-based Release_Procedure contract documented here (OD-13).
- A-03. The brand asset source named in FR-004 does not exist yet (PL-001 OD-F15, still unresolved); PL-014 defines the generation pipeline and ships it with the existing placeholder artwork until real brand assets arrive, and the Platform_Test_Suite is written against whichever asset is current, not against a specific placeholder's pixel content.
- A-04. The Permission_Set required at the time this spec is implemented is exactly the one PL-001 already declared (camera, coarse/fine location, network state, internet, post-notifications on Android; camera and when-in-use location usage descriptions on iOS), because no new Platform_Port has shipped since PL-001. If a later spec adds a Platform_Port needing a new permission, that spec updates the Permission_Set and FR-011's justification list; PL-014 does not speculatively add one (OD-15).
- A-05. Android App Bundle is the default release output per FR-037, because Google Play requires it for new app submissions; a universal APK remains available as a documented alternative command for sideloading or non-Play distribution (OD-14).
- A-06. Push provider selection (Firebase Cloud Messaging, APNs direct, or another) is not decided (PL-009 OD-01, inherited here). PL-014 confirms the absence of a committed provider configuration file and the client's graceful unavailable/failed path; it does not select or configure a provider (OD-16).
- A-07. The Update_Channel value introduced in FR-040/FR-041 is a static, versioned string with no runtime effect beyond being reported, because PL-001 Requirement 28.4 keeps the auto-update port disabled and this spec does not change that (OD-17).
- A-08. Technical/engineering values this spec needs (icon pixel dimensions per density, splash timing, the exact retry/timeout numbers of FR-024) follow the platform's own published requirements (Android/iOS density tables, existing PL-001 defaults) and are engineering values, not Product-Owner-gated policy values, consistent with `business-rules.md`'s distinction.

### Open decisions for Product Owner

| ID | Decision | Assumption used meanwhile |
|---|---|---|
| OD-11 | Whether and when to create a Google Play developer account and purchase (or generate) an Android keystore | None created or purchased by this spec; Unsigned_Build only |
| OD-12 | Whether and when to enroll in the Apple Developer Program and obtain a distribution certificate and provisioning profile | None obtained by this spec; Unsigned_Build only |
| OD-13 | Secret_Store product: GitHub Actions secrets (current CI) versus a dedicated secret vault | GitHub Actions repository/environment secrets, per A-02 |
| OD-14 | Android App Bundle versus universal APK as the primary distribution artifact | App Bundle by default, APK documented as an alternative, per A-05 |
| OD-15 | Final native Permission_Set once later specs add Platform_Ports beyond PL-001's set | PL-001's existing Permission_Set only, per A-04 |
| OD-16 | Push provider selection and its service-account/configuration file | No provider configured; `Push_Readiness` stays in its unavailable/failed path, per A-06 |
| OD-17 | Update_Channel policy and whether/when to implement a non-disabled `AutoUpdatePort` | Static, inert channel field only; port stays disabled, per A-07 |
| OD-18 | Windows code-signing approach: purchased Authenticode certificate versus a cloud-HSM signing service (required by CA industry rules since mid-2023 for OV/EV certificates) | Neither purchased; Unsigned_Build only until decided |
| OD-19 | macOS Developer ID enrollment and Apple notarization credential provisioning | Neither provisioned; Unsigned_Build only until decided |
| OD-20 | Brand asset source (logo, icon artwork, splash imagery) — inherited from PL-001 OD-F15, still unresolved | Existing PL-001 placeholder artwork used as the pipeline's input until real assets arrive |
