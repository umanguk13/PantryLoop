// PL-001 task 11.4 (Requirement 13.2): no user-visible literal strings in Angular templates
// (external .html and inline `template:`) or component code. Text must go through translation
// keys (Transloco `transloco` pipe, `t(...)`, `translate(...)`, or the `*transloco` directive).
//
// Scope rules, kept deliberately narrow so the check stays free of false positives:
//  - Templates: static text nodes, interpolations and bound user-visible attributes
//    (title, alt, placeholder, aria-label, ...) holding a string literal not wrapped in a
//    translation call, and static user-visible attributes with literal text.
//  - Component code: inside @Component classes, string literals assigned to user-visible
//    property names (label, title, message, ...) and passed to alert/confirm/prompt/setTitle.
//  - Test files (*.test.ts, *.spec.ts), node_modules, dist, coverage and index.html are skipped.
//  - Directories in EXEMPT_DIRECTORIES (development-only code) are skipped. See its comment.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import {
  parseTemplate,
  TmplAstBoundAttribute,
  TmplAstBoundText,
  TmplAstText,
  TmplAstTextAttribute,
  ASTWithSource,
  PropertyRead,
  RecursiveAstVisitor,
} from "@angular/compiler";

/** HTML attributes whose value is rendered or announced to the user. */
export const USER_VISIBLE_ATTRIBUTES = new Set([
  "title",
  "alt",
  "placeholder",
  "label",
  "aria-label",
  "aria-description",
  "aria-placeholder",
  "aria-roledescription",
  "aria-valuetext",
  "summary",
  "content",
]);

/** Property names in component code whose string value is shown to the user. */
export const USER_VISIBLE_PROPERTIES = new Set([
  "label",
  "title",
  "subtitle",
  "text",
  "message",
  "placeholder",
  "description",
  "heading",
  "tooltip",
  "caption",
  "hint",
  "ariaLabel",
  "errorMessage",
  "buttonText",
]);

const USER_VISIBLE_CALLS = new Set(["alert", "confirm", "prompt", "setTitle"]);
const TRANSLATION_FUNCTIONS = new Set(["t", "translate", "instant"]);
const TRANSLATION_PIPES = new Set(["transloco", "translate"]);
const HAS_LETTER = /\p{L}/u;

const SKIPPED_DIRS = new Set(["node_modules", "dist", "coverage", ".nx"]);
const isTestFile = (name) => /\.(test|spec)\.ts$/.test(name);

/** Collects string literals that are rendered without a translation call. */
class LiteralFinder extends RecursiveAstVisitor {
  found = [];
  visitCall(ast, context) {
    const receiver = ast.receiver;
    if (
      receiver instanceof PropertyRead &&
      TRANSLATION_FUNCTIONS.has(receiver.name)
    ) {
      return;
    }
    super.visitCall(ast, context);
  }
  visitPipe(ast, context) {
    if (TRANSLATION_PIPES.has(ast.name)) return;
    super.visitPipe(ast, context);
  }
  visitLiteralPrimitive(ast) {
    if (typeof ast.value === "string" && HAS_LETTER.test(ast.value)) {
      this.found.push(ast.value);
    }
  }
}

const literalsIn = (expression) => {
  const finder = new LiteralFinder();
  const ast = expression instanceof ASTWithSource ? expression.ast : expression;
  ast.visit(finder);
  return finder.found;
};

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

/**
 * Checks one template string. `lineOffset` is the 0-based line where the template starts.
 * @returns {{line: number, message: string}[]}
 */
export const checkTemplate = (template, lineOffset = 0) => {
  const violations = [];
  let parsed;
  try {
    parsed = parseTemplate(template, "template.html", {
      preserveWhitespaces: false,
    });
  } catch (error) {
    return [
      {
        line: lineOffset + 1,
        message: `Template cannot be parsed: ${error.message}`,
      },
    ];
  }
  if (parsed.errors?.length) {
    return parsed.errors.map((e) => ({
      line: lineOffset + 1,
      message: `Template cannot be parsed: ${e.msg}`,
    }));
  }
  const report = (node, what) => {
    const line = (node.sourceSpan?.start?.line ?? 0) + lineOffset + 1;
    violations.push({ line, message: what });
  };
  const seen = new Set();
  const walk = (node) => {
    if (node === null || typeof node !== "object" || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) return node.forEach(walk);
    if (node instanceof TmplAstText) {
      if (HAS_LETTER.test(node.value)) {
        report(
          node,
          `Literal text "${node.value.trim()}" must use a translation key.`,
        );
      }
      return;
    }
    if (node instanceof TmplAstBoundText) {
      for (const text of literalsIn(node.value)) {
        report(
          node,
          `Literal string "${text}" in interpolation must use a translation key.`,
        );
      }
      // Static fragments between interpolations are part of the same BoundText.
      const strings = node.value.ast.strings ?? [];
      for (const fragment of strings) {
        if (HAS_LETTER.test(fragment)) {
          report(
            node,
            `Literal text "${fragment.trim()}" must use a translation key.`,
          );
        }
      }
      return;
    }
    if (node instanceof TmplAstTextAttribute) {
      if (
        USER_VISIBLE_ATTRIBUTES.has(node.name.toLowerCase()) &&
        HAS_LETTER.test(node.value)
      ) {
        report(
          node,
          `Literal ${node.name}="${node.value}" must use a translation key.`,
        );
      }
      return;
    }
    if (node instanceof TmplAstBoundAttribute) {
      if (USER_VISIBLE_ATTRIBUTES.has(node.name.toLowerCase())) {
        for (const text of literalsIn(node.value)) {
          report(
            node,
            `Literal string "${text}" bound to ${node.name} must use a translation key.`,
          );
        }
      }
      return;
    }
    for (const [key, value] of Object.entries(node)) {
      if (!SKIPPED_KEYS.has(key)) walk(value);
    }
  };
  walk(parsed.nodes);
  return violations;
};

const decoratorName = (decorator) => {
  const expr = decorator.expression;
  return ts.isCallExpression(expr) && ts.isIdentifier(expr.expression)
    ? expr.expression.text
    : undefined;
};

const staticString = (node) =>
  ts.isStringLiteralLike(node) ? node.text : undefined;

/** Checks the TypeScript source of a component file (inline templates and component code). */
export const checkTypeScript = (fileName, text) => {
  const source = ts.createSourceFile(
    fileName,
    text,
    ts.ScriptTarget.Latest,
    true,
  );
  const violations = [];
  const lineOf = (node) =>
    source.getLineAndCharacterOfPosition(node.getStart(source)).line;

  const checkComponentClass = (cls, componentDecorator) => {
    const config = componentDecorator.expression.arguments[0];
    if (config && ts.isObjectLiteralExpression(config)) {
      for (const prop of config.properties) {
        if (
          ts.isPropertyAssignment(prop) &&
          prop.name.getText(source) === "template"
        ) {
          const value = staticString(prop.initializer);
          if (value !== undefined) {
            // +1 skips the opening backtick line when the template starts on the next line.
            violations.push(...checkTemplate(value, lineOf(prop.initializer)));
          }
        }
      }
    }
    const visit = (node) => {
      if (
        (ts.isPropertyAssignment(node) || ts.isPropertyDeclaration(node)) &&
        node.name &&
        (ts.isIdentifier(node.name) || ts.isStringLiteralLike(node.name)) &&
        USER_VISIBLE_PROPERTIES.has(node.name.text) &&
        node.initializer
      ) {
        const value = staticString(node.initializer);
        if (value !== undefined && HAS_LETTER.test(value)) {
          violations.push({
            line: lineOf(node.initializer) + 1,
            message: `Literal string "${value}" assigned to ${node.name.text} must use a translation key.`,
          });
        }
      }
      if (ts.isCallExpression(node)) {
        const callee = ts.isIdentifier(node.expression)
          ? node.expression.text
          : ts.isPropertyAccessExpression(node.expression)
            ? node.expression.name.text
            : undefined;
        if (callee && USER_VISIBLE_CALLS.has(callee)) {
          for (const arg of node.arguments) {
            const value = staticString(arg);
            if (value !== undefined && HAS_LETTER.test(value)) {
              violations.push({
                line: lineOf(arg) + 1,
                message: `Literal string "${value}" passed to ${callee}() must use a translation key.`,
              });
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    cls.members.forEach(visit);
  };

  const find = (node) => {
    if (ts.isClassDeclaration(node)) {
      const decorators = ts.getDecorators(node) ?? [];
      const component = decorators.find(
        (d) => decoratorName(d) === "Component",
      );
      if (component) checkComponentClass(node, component);
    }
    ts.forEachChild(node, find);
  };
  find(source);
  return violations.sort((a, b) => a.line - b.line);
};

export const checkFile = (path) => {
  const text = readFileSync(path, "utf8");
  return path.endsWith(".html")
    ? checkTemplate(text)
    : checkTypeScript(path, text);
};

/**
 * Directories exempt from both i18n checkers (literal strings and translation keys), as
 * repository-relative paths. `apps/frontend/web/src/dev` holds development-only code (the
 * component gallery). The web build replaces its entry points through `fileReplacements`, so
 * none of it reaches production output; `tools/scripts/web-build-profiles.test.mjs` proves
 * that. Its English-only strings therefore need no translation keys. Add nothing else here
 * without the same proof.
 */
export const EXEMPT_DIRECTORIES = ["apps/frontend/web/src/dev"];

const isExemptDirectory = (full) => {
  const normalized = full.replaceAll("\\", "/");
  return EXEMPT_DIRECTORIES.some(
    (exempt) => normalized === exempt || normalized.endsWith(`/${exempt}`),
  );
};

export const findFiles = (dir) => {
  if (!existsSync(dir)) return [];
  if (isExemptDirectory(dir)) return [];
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIPPED_DIRS.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...findFiles(full));
    else if (
      (entry.name.endsWith(".html") && entry.name !== "index.html") ||
      (entry.name.endsWith(".ts") &&
        !entry.name.endsWith(".d.ts") &&
        !isTestFile(entry.name))
    ) {
      out.push(full);
    }
  }
  return out;
};

/** @returns {{file: string, line: number, message: string}[]} */
export const checkRoots = (roots, base = process.cwd()) =>
  roots.flatMap((root) =>
    findFiles(root).flatMap((file) =>
      checkFile(file).map((v) => ({
        file: relative(base, file).replaceAll("\\", "/"),
        ...v,
      })),
    ),
  );
