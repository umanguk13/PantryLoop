import type { Translation } from "@jsverse/transloco";

/**
 * Pseudo-locale (Requirement 13.9). A non-production locale that renders the English
 * catalog with accented letters, bracket markers and padding so every message is at least
 * 40 percent longer. It exposes layouts that clip or overlap longer translations, and text
 * that bypasses the catalog (it stays unaccented).
 *
 * ICU syntax is preserved: arguments (`{name}`), `plural`/`select`/`selectordinal` keys,
 * `#`, and apostrophe-quoted text are copied unchanged. Only literal text is rewritten.
 */
export const PSEUDO_LOCALE = "en-XA";

/** Minimum length ratio of a pseudo-localized message to its source. */
export const PSEUDO_EXPANSION_FACTOR = 1.4;

const PAD = "~";

const ACCENTS: Readonly<Record<string, string>> = {
  a: "á",
  b: "ƀ",
  c: "ç",
  d: "ð",
  e: "é",
  f: "ƒ",
  g: "ĝ",
  h: "ĥ",
  i: "í",
  j: "ĵ",
  k: "ķ",
  l: "ļ",
  m: "ɱ",
  n: "ñ",
  o: "ó",
  p: "þ",
  q: "ǫ",
  r: "ŕ",
  s: "š",
  t: "ţ",
  u: "ú",
  v: "ṽ",
  w: "ŵ",
  x: "ẋ",
  y: "ý",
  z: "ž",
  A: "Á",
  B: "Ɓ",
  C: "Ç",
  D: "Ð",
  E: "É",
  F: "Ƒ",
  G: "Ĝ",
  H: "Ĥ",
  I: "Í",
  J: "Ĵ",
  K: "Ķ",
  L: "Ļ",
  M: "Ṁ",
  N: "Ñ",
  O: "Ó",
  P: "Þ",
  Q: "Ǫ",
  R: "Ŕ",
  S: "Š",
  T: "Ţ",
  U: "Ú",
  V: "Ṽ",
  W: "Ŵ",
  X: "Ẋ",
  Y: "Ý",
  Z: "Ž",
};

function accent(text: string): string {
  let out = "";
  for (const ch of text) out += ACCENTS[ch] ?? ch;
  return out;
}

const COMPLEX_TYPES = new Set(["plural", "select", "selectordinal"]);

/** Index of the `}` that closes the `{` at `open`, honouring nesting and quoting. */
function findClose(msg: string, open: number): number {
  let depth = 0;
  for (let i = open; i < msg.length; i++) {
    const ch = msg[i];
    if (ch === "'") {
      i = skipQuote(msg, i) - 1;
    } else if (ch === "{") {
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * ICU apostrophe quoting: `''` is a literal apostrophe, and `'` directly before `{`, `}`,
 * `#` or `|` starts a quoted run that ends at the next single `'`. Returns the index after
 * the quoted run, or after the single apostrophe when it does not start a run.
 */
function skipQuote(msg: string, at: number): number {
  if (msg[at + 1] === "'") return at + 2;
  if (!"{}#|".includes(msg[at + 1] ?? "")) return at + 1;
  let i = at + 1;
  while (i < msg.length) {
    if (msg[i] === "'") {
      if (msg[i + 1] === "'") i += 2;
      else return i + 1;
    } else {
      i++;
    }
  }
  return msg.length;
}

/** Rewrites the sub-messages inside `{name, plural|select, key {msg} ...}`; keys stay as they are. */
function transformBranches(body: string, plural: boolean): string {
  let out = "";
  let i = 0;
  while (i < body.length) {
    if (body[i] === "{") {
      const close = findClose(body, i);
      if (close < 0) return out + body.slice(i);
      out += `{${transformLevel(body.slice(i + 1, close), plural)}}`;
      i = close + 1;
    } else {
      out += body[i];
      i++;
    }
  }
  return out;
}

/** Transforms one message level and appends padding worth 40 percent of its literal text. */
function transformLevel(msg: string, inPlural: boolean): string {
  let out = "";
  let literal = "";
  let literalLength = 0;
  const flush = (): void => {
    out += accent(literal);
    literal = "";
  };
  let i = 0;
  while (i < msg.length) {
    const ch = msg[i] as string;
    if (ch === "'") {
      const next = skipQuote(msg, i);
      flush();
      out += msg.slice(i, next);
      i = next;
    } else if (ch === "{") {
      const close = findClose(msg, i);
      if (close < 0) {
        literal += msg.slice(i);
        break;
      }
      flush();
      out += transformArgument(msg.slice(i, close + 1));
      i = close + 1;
    } else if (ch === "#" && inPlural) {
      flush();
      out += ch;
      i++;
    } else {
      literal += ch;
      literalLength++;
      i++;
    }
  }
  flush();
  return (
    out + PAD.repeat(Math.ceil(literalLength * (PSEUDO_EXPANSION_FACTOR - 1)))
  );
}

function transformArgument(arg: string): string {
  const inner = arg.slice(1, -1);
  const first = inner.indexOf(",");
  if (first < 0) return arg;
  const second = inner.indexOf(",", first + 1);
  if (second < 0) return arg;
  const type = inner.slice(first + 1, second).trim();
  if (!COMPLEX_TYPES.has(type)) return arg;
  const body = inner.slice(second + 1);
  return `{${inner.slice(0, second + 1)}${transformBranches(body, type !== "select")}}`;
}

/**
 * Returns the pseudo-localized form of one ICU message. The result is a valid ICU message
 * with the same arguments and at least `PSEUDO_EXPANSION_FACTOR` times the source length,
 * including messages that consist only of arguments.
 */
export function pseudoLocalizeMessage(message: string): string {
  const body = transformLevel(message, false);
  const wrapped = `[${body}]`;
  const target = Math.ceil(message.length * PSEUDO_EXPANSION_FACTOR);
  return wrapped.length >= target
    ? wrapped
    : `[${body}${PAD.repeat(target - wrapped.length)}]`;
}

/** Pseudo-localizes every string in a (possibly nested) catalog. */
export function pseudoLocalizeCatalog(catalog: Translation): Translation {
  const out: Translation = {};
  for (const [key, value] of Object.entries(catalog)) {
    out[key] =
      typeof value === "string"
        ? pseudoLocalizeMessage(value)
        : typeof value === "object" && value !== null && !Array.isArray(value)
          ? pseudoLocalizeCatalog(value as Translation)
          : value;
  }
  return out;
}

export function isPseudoLocale(value: string): boolean {
  return value === PSEUDO_LOCALE;
}
