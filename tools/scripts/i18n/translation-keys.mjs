// PL-001 task 11.6 (Requirement 13.5): translation keys used in code, the English catalog and
// the other locale catalogs must agree.
//  - A key used in code but absent from the English catalog fails.
//  - An English key that no code uses fails.
//  - A key in another locale catalog that the English catalog lacks fails.
//
// Catalogs: `<...>/assets/i18n/<scope>/<lang>.json`. A catalog key is flattened with dots and
// addressed as `<scope>.<path>`, for example `shell.skipToContent`.
//
// Usage detection (literal keys only):
//  - TypeScript: first argument of t(), translate(), instant(), selectTranslate(),
//    translateObject(), selectTranslateObject(). An object argument with `scope: "x"` (string
//    literal) qualifies the key as `x.<key>`.
//  - Templates (external and inline): t('key') / translate('key') calls, `'key' | transloco` and
//    `| translate` pipes. `*transloco="let t; scope: 'x'"` qualifies keys inside that block.
//  - Other keys must already carry their scope prefix.
//  - Dynamic keys cannot be seen. Declare them with a comment: `i18n-used: scope.a, scope.b`.
// Test files are not scanned, so a key used only by tests counts as unused.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import {
  parseTemplate,
  ASTWithSource,
  LiteralPrimitive,
  PropertyRead,
  RecursiveAstVisitor,
  TmplAstBoundAttribute,
  TmplAstTemplate,
} from "@angular/compiler";
import { findFiles } from "./literal-strings.mjs";

const TS_CALLS = new Set([
  "t",
  "translate",
  "instant",
  "selectTranslate",
  "translateObject",
  "selectTranslateObject",
]);
const TEMPLATE_CALLS = new Set(["t", "translate"]);
const TEMPLATE_PIPES = new Set(["transloco", "translate"]);
const DECLARED = /i18n-used:\s*([^\r\n*]+)/g;
const SKIPPED_DIRS = new Set(["node_modules", "dist", "coverage", ".nx"]);
const CATALOG = /(?:^|\/)assets\/i18n\/([^/]+)\/([^/]+)\.json$/;
const SKIPPED_KEYS = new Set([
  "sourceSpan",
  "startSourceSpan",
  "endSourceSpan",
  "i18n",
  "keySpan",
  "valueSpan",
  "nameSpan",
  "handlerSpan",
  "span",
  "parent",
]);

const qualify = (scope, key) => (scope ? `${scope}.${key}` : key);

/** @returns {{key: string, line: number}[]} usages in a template; lines are 1-based. */
export const keysInTemplate = (template, lineOffset = 0) => {
  const parsed = parseTemplate(template, "template.html", {
    preserveWhitespaces: false,
  });
  const used = [];
  const seen = new Set();
  const walk = (node, scope, line) => {
    if (node === null || typeof node !== "object" || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      return node.forEach((child) => walk(child, scope, line));
    }
    const here = node.sourceSpan?.start?.line ?? line;
    if (node instanceof ASTWithSource) {
      const ast = node.ast;
      const visitor = new (class extends RecursiveAstVisitor {
        visitCall(call, context) {
          const receiver = call.receiver;
          const first = call.args[0];
          if (
            receiver instanceof PropertyRead &&
            TEMPLATE_CALLS.has(receiver.name) &&
            first instanceof LiteralPrimitive &&
            typeof first.value === "string"
          ) {
            used.push({
              key: qualify(scope, first.value),
              line: line + lineOffset + 1,
            });
          }
          super.visitCall(call, context);
        }
        visitPipe(pipe, context) {
          if (
            TEMPLATE_PIPES.has(pipe.name) &&
            pipe.exp instanceof LiteralPrimitive &&
            typeof pipe.exp.value === "string"
          ) {
            used.push({
              key: qualify(scope, pipe.exp.value),
              line: line + lineOffset + 1,
            });
          }
          super.visitPipe(pipe, context);
        }
      })();
      ast.visit(visitor);
      return;
    }
    let inner = scope;
    if (node instanceof TmplAstTemplate) {
      const attr = node.templateAttrs.find(
        (a) =>
          a instanceof TmplAstBoundAttribute &&
          a.name === "translocoScope" &&
          a.value.ast instanceof LiteralPrimitive &&
          typeof a.value.ast.value === "string",
      );
      if (attr) inner = attr.value.ast.value;
    }
    for (const [key, value] of Object.entries(node)) {
      if (!SKIPPED_KEYS.has(key)) walk(value, inner, here);
    }
  };
  walk(parsed.nodes, undefined, 0);
  return used;
};

const staticString = (node) =>
  ts.isStringLiteralLike(node) ? node.text : undefined;

const decoratorTemplate = (node) => {
  if (!ts.isClassDeclaration(node)) return undefined;
  for (const decorator of ts.getDecorators(node) ?? []) {
    const call = decorator.expression;
    if (
      ts.isCallExpression(call) &&
      ts.isIdentifier(call.expression) &&
      call.expression.text === "Component" &&
      call.arguments[0] &&
      ts.isObjectLiteralExpression(call.arguments[0])
    ) {
      for (const prop of call.arguments[0].properties) {
        if (
          ts.isPropertyAssignment(prop) &&
          prop.name.getText() === "template" &&
          staticString(prop.initializer) !== undefined
        ) {
          return prop.initializer;
        }
      }
    }
  }
  return undefined;
};

/** @returns {{key: string, line: number}[]} */
export const keysInTypeScript = (fileName, text) => {
  const source = ts.createSourceFile(
    fileName,
    text,
    ts.ScriptTarget.Latest,
    true,
  );
  const used = [];
  const lineOf = (node) =>
    source.getLineAndCharacterOfPosition(node.getStart(source)).line;
  const visit = (node) => {
    const template = decoratorTemplate(node);
    if (template) {
      used.push(...keysInTemplate(template.text, lineOf(template)));
    }
    if (ts.isCallExpression(node)) {
      const callee = ts.isIdentifier(node.expression)
        ? node.expression.text
        : ts.isPropertyAccessExpression(node.expression)
          ? node.expression.name.text
          : undefined;
      const first = node.arguments[0];
      if (
        callee &&
        TS_CALLS.has(callee) &&
        first &&
        staticString(first) !== undefined
      ) {
        let scope;
        for (const arg of node.arguments.slice(1)) {
          if (!ts.isObjectLiteralExpression(arg)) continue;
          for (const prop of arg.properties) {
            if (
              ts.isPropertyAssignment(prop) &&
              prop.name.getText() === "scope" &&
              staticString(prop.initializer) !== undefined
            ) {
              scope = staticString(prop.initializer);
            }
          }
        }
        used.push({
          key: qualify(scope, staticString(first)),
          line: lineOf(first) + 1,
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return used;
};

const declaredKeys = (text) => {
  const used = [];
  const lines = text.split("\n");
  lines.forEach((line, index) => {
    for (const match of line.matchAll(DECLARED)) {
      for (const key of match[1].split(",")) {
        if (key.trim()) used.push({ key: key.trim(), line: index + 1 });
      }
    }
  });
  return used;
};

/** @returns {{key: string, line: number}[]} */
export const keysInFile = (path) => {
  const text = readFileSync(path, "utf8");
  const found = path.endsWith(".html")
    ? keysInTemplate(text)
    : keysInTypeScript(path, text);
  return [...found, ...declaredKeys(text)];
};

const flatten = (value, prefix, out) => {
  for (const [name, child] of Object.entries(value)) {
    const key = prefix ? `${prefix}.${name}` : name;
    if (child !== null && typeof child === "object" && !Array.isArray(child)) {
      flatten(child, key, out);
    } else {
      out.push(key);
    }
  }
  return out;
};

const findCatalogs = (dir) => {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIPPED_DIRS.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...findCatalogs(full));
    else if (CATALOG.test(full.replaceAll("\\", "/"))) out.push(full);
  }
  return out;
};

/**
 * Compares usage against catalogs.
 * @returns {{file: string, line: number, message: string}[]}
 */
export const checkKeys = (roots, base = process.cwd()) => {
  const rel = (file) => relative(base, file).replaceAll("\\", "/");
  const violations = [];

  /** @type {Map<string, {file: string}>} English keys with their catalog file. */
  const english = new Map();
  /** @type {{lang: string, key: string, file: string}[]} */
  const others = [];
  for (const file of roots.flatMap(findCatalogs)) {
    const [, scope, lang] = file.replaceAll("\\", "/").match(CATALOG);
    let json;
    try {
      json = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
    } catch (error) {
      violations.push({
        file: rel(file),
        line: 1,
        message: `Catalog is not valid JSON: ${error.message}`,
      });
      continue;
    }
    if (json === null || typeof json !== "object" || Array.isArray(json)) {
      violations.push({
        file: rel(file),
        line: 1,
        message: "Catalog must be a JSON object.",
      });
      continue;
    }
    for (const key of flatten(json, "", [])) {
      const full = `${scope}.${key}`;
      if (lang === "en") english.set(full, { file: rel(file) });
      else others.push({ lang, key: full, file: rel(file) });
    }
  }

  const usedKeys = new Set();
  for (const file of roots.flatMap(findFiles)) {
    let usages;
    try {
      usages = keysInFile(file);
    } catch (error) {
      violations.push({
        file: rel(file),
        line: 1,
        message: `Cannot scan file: ${error.message}`,
      });
      continue;
    }
    for (const { key, line } of usages) {
      usedKeys.add(key);
      if (!english.has(key)) {
        violations.push({
          file: rel(file),
          line,
          message: `Key "${key}" is used in code but missing from the English catalog.`,
        });
      }
    }
  }
  for (const [key, { file }] of english) {
    if (!usedKeys.has(key)) {
      violations.push({
        file,
        line: 1,
        message: `English key "${key}" is not used in code.`,
      });
    }
  }
  for (const { lang, key, file } of others) {
    if (!english.has(key)) {
      violations.push({
        file,
        line: 1,
        message: `Key "${key}" in the ${lang} catalog is not in the English catalog.`,
      });
    }
  }
  return violations;
};
