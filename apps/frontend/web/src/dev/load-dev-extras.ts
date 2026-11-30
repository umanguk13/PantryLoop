/**
 * Development loader for dev tools and mock providers. Production configurations replace this
 * file with `load-dev-extras.production.ts` through `fileReplacements`, so `dev-only.ts` never
 * enters the production module graph. A guarded `import()` alone is not enough: esbuild emits the
 * chunk before it removes the dead branch.
 */
export function loadDevExtras(): void {
  void import("./dev-only.ts").then((m) => {
    m.installDevelopmentExtras(globalThis);
  });
}
