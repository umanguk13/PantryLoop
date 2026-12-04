import "@angular/compiler";
import { createApplication } from "@angular/platform-browser";
import { TranslocoService } from "@jsverse/transloco";
import { expect, test } from "vitest";
import fc from "fast-check";
import {
  I18N_CATALOG_FETCH,
  PSEUDO_EXPANSION_FACTOR,
  PSEUDO_LOCALE,
  provideI18n,
  pseudoLocalizeCatalog,
  pseudoLocalizeMessage,
  type CatalogFetch,
} from "./index.ts";

// Validates: Requirements 13.9

/** Everything in a message that must survive: arguments, `#`, plural/select keys, quoted text. */
function syntaxSkeleton(message: string): string[] {
  return [
    ...message.matchAll(
      /\{[^{}]*?(?:,\s*(?:plural|select|selectordinal)\s*,)?|\}|#|'[{}#][^']*'|\b(?:one|other|few|many|zero|two|=\d+)\s*(?=\{)/g,
    ),
  ].map((m) => m[0].replace(/\s+/g, " "));
}

test("expands plain text by at least 40 percent with accents and markers", () => {
  const out = pseudoLocalizeMessage("Skip to main content");
  expect(out.startsWith("[")).toBe(true);
  expect(out.endsWith("]")).toBe(true);
  expect(out).toContain("Šķíþ");
  expect(out.length).toBeGreaterThanOrEqual(Math.ceil(20 * 1.4));
});

test("keeps arguments, plural keys and # unchanged", () => {
  const src =
    "{count, plural, =0 {No notifications} one {# notification} other {# notifications}}";
  const out = pseudoLocalizeMessage(src);
  expect(out).toMatch(
    /\{count, plural, =0 \{[^{}]*\} one \{#[^{}]*\} other \{#[^{}]*\}\}/,
  );
  expect(out).not.toContain("notification");
  expect(out.length).toBeGreaterThanOrEqual(
    src.length * PSEUDO_EXPANSION_FACTOR,
  );
});

test("keeps select keys, nested arguments and quoted braces", () => {
  const out = pseudoLocalizeMessage(
    "{state, select, RESERVED {Reserved for {ngo}} other {Unknown}} '{literal}' it''s",
  );
  expect(out).toContain("{state, select, RESERVED {");
  expect(out).toContain("{ngo}");
  expect(out).toContain("'{literal}'");
  expect(out).toContain("''");
});

test("a message made only of an argument is still expanded", () => {
  const out = pseudoLocalizeMessage("{count}");
  expect(out).toContain("{count}");
  expect(out.length).toBeGreaterThanOrEqual(Math.ceil(7 * 1.4));
});

test("pseudo-localizes nested catalogs and leaves non-strings alone", () => {
  const out = pseudoLocalizeCatalog({ a: "Hi {x}", b: { c: "Bye" }, n: 3 });
  expect(out["a"]).toContain("{x}");
  expect((out["b"] as Record<string, string>)["c"]).toMatch(/^\[Ɓýé~*\]$/);
  expect(out["n"]).toBe(3);
});

const word = fc.stringMatching(/^[A-Za-z]{1,10}$/);
const argName = fc.stringMatching(/^[a-z][a-zA-Z0-9]{0,6}$/);
const textPart = fc
  .array(word, { minLength: 1, maxLength: 4 })
  .map((w) => `${w.join(" ")} `);
const simpleArg = argName.map((n) => `{${n}}`);
const pluralArg = fc
  .tuple(argName, textPart, textPart)
  .map(([n, a, b]) => `{${n}, plural, =0 {${a}} one {# ${a}} other {# ${b}}}`);
const selectArg = fc
  .tuple(argName, textPart, argName)
  .map(([n, a, m]) => `{${n}, select, A {${a}{${m}}} other {${a}}}`);
const message = fc
  .array(fc.oneof(textPart, simpleArg, pluralArg, selectArg), {
    minLength: 1,
    maxLength: 6,
  })
  .map((parts) => parts.join(""));

test("property: ICU syntax survives and length is at least 1.4x the source", () => {
  fc.assert(
    fc.property(message, (src) => {
      const out = pseudoLocalizeMessage(src);
      expect(out.length).toBeGreaterThanOrEqual(
        Math.ceil(src.length * PSEUDO_EXPANSION_FACTOR),
      );
      expect(syntaxSkeleton(out)).toEqual(syntaxSkeleton(src));
      const braces = (s: string): number =>
        [...s].reduce((d, c) => d + (c === "{" ? 1 : c === "}" ? -1 : 0), 0);
      expect(braces(out)).toBe(0);
    }),
  );
});

test("the loader serves the pseudo-locale only when it is enabled", async () => {
  const fetchCatalog: CatalogFetch = (url) => {
    expect(url).toContain("/en.json");
    return Promise.resolve(
      new Response(JSON.stringify({ greeting: "Hello, {name}!" })),
    );
  };
  const app = await createApplication({
    providers: [
      provideI18n({ production: false, pseudoLocale: true }),
      { provide: I18N_CATALOG_FETCH, useValue: fetchCatalog },
    ],
  });
  const t = app.injector.get(TranslocoService);
  t.setActiveLang(PSEUDO_LOCALE);
  await new Promise<void>((resolve) =>
    t.load(PSEUDO_LOCALE).subscribe(() => resolve()),
  );
  const text = t.translate("greeting", { name: "Asha" });
  expect(text).toContain("Asha");
  expect(text.length).toBeGreaterThanOrEqual(
    Math.ceil("Hello, Asha!".length * 1.4),
  );
  expect(document.documentElement.lang).toBe(PSEUDO_LOCALE);
  app.destroy();
});

test("production builds cannot enable the pseudo-locale", () => {
  expect(() => provideI18n({ production: true, pseudoLocale: true })).toThrow();
});
