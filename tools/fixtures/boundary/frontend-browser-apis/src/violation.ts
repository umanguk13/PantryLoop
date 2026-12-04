// DELIBERATE VIOLATION (Requirement 2.4: direct browser storage, cookie and navigation APIs outside core/platform).
// Never linted by the normal run (tools/fixtures/** is ignored in eslint.config.mjs).
// Proven by tools/scripts/boundary-fixture-frontend.test.mjs, which lints this file as if it lived at the path below.
// @lint-as libs/frontend/features/donor/src/lib/store.ts
export const store = (value: string): void => {
  localStorage.setItem("k", value);
  sessionStorage.setItem("k", value);
  void indexedDB;
  document.cookie = "k=v";
  window.open("https://example.org");
  window.location.href = "https://example.org";
};
