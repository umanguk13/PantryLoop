# mobile (placeholder)

This Nx project is a placeholder so the workspace validates. It contains no application code, and its `build` target is a no-op (`nx:noop`).

The real Capacitor (Android/iOS) wrapper of the shared Angular app is delivered in **PL-001**. Do not add Angular or Capacitor code here in PL-000.

## Committed and ignored native files

The `android/` and `ios/` projects are committed. Build outputs (`build/`, `.gradle/`, `Pods/`, `DerivedData/`, `*.apk`, `*.aab`, `*.ipa`), copied web assets (`.../assets/public`, `App/App/public`), generated Capacitor config copies and local files (`local.properties`, `xcuserdata`) are git-ignored. See the Capacitor section in the root `.gitignore`.

## Signing material (supplied at release time, PL-014)

No signing material is ever committed or placed in a bundle. This covers Android keystores (`*.jks`, `*.keystore`), `keystore.properties`, iOS certificates and profiles (`*.p12`, `*.p8`, `*.mobileprovision`), and push configuration (`google-services.json`, `GoogleService-Info.plist`).
PL-014 (release pipeline) injects these from the CI secret store at build time, writes them to the ignored paths above on the runner, and removes them after the job. Local debug builds use the default debug signing. Until PL-014 exists, release builds are not produced.
