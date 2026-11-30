/**
 * Development-only code. It is reached only through a dynamic import guarded by
 * `environment.devToolsEnabled`, so production builds drop this chunk. The marker below is
 * asserted absent from production output by `tools/scripts/web-build-profiles.test.mjs`.
 */
export const DEV_ONLY_MARKER = "PANTRYLOOP_DEV_ONLY_a7c1e9";

/** Placeholder for dev tools and mock providers. The component gallery lives in `./gallery`. */
export function installDevelopmentExtras(target: object): void {
  Object.defineProperty(target, "__pantryloopDev", {
    value: Object.freeze({ marker: DEV_ONLY_MARKER }),
    enumerable: false,
  });
}
