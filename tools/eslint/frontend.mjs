// Frontend-only ESLint configuration (PL-001 Requirement 3.5).
// Template accessibility rules run at error severity on external (.html) and inline templates.
import angular from "angular-eslint";
import tseslint from "typescript-eslint";

const FRONTEND_TEMPLATE_FILES = [
  "apps/frontend/**/*.html",
  "libs/frontend/**/*.html",
];
const FRONTEND_TS_FILES = ["apps/frontend/**/*.ts", "libs/frontend/**/*.ts"];

const errorOnly = (rules = {}) =>
  Object.fromEntries(
    Object.entries(rules).map(([name, setting]) => [
      name,
      Array.isArray(setting) ? ["error", ...setting.slice(1)] : "error",
    ]),
  );

// ---------------------------------------------------------------------------
// Restricted imports and APIs (PL-001 Requirements 2.4-2.8).
// no-restricted-* settings replace each other, so each file area gets the full
// computed setting. Later blocks override earlier ones for files they match.
// ---------------------------------------------------------------------------
const PLATFORM = "libs/frontend/core/platform";
const DESKTOP_CONTRACT = `${PLATFORM}/src/desktop-contract`;
const TEST_FILES = ["**/*.test.ts", "**/*.spec.ts", "**/e2e/**", "**/*-e2e/**"];

/** Browser storage and navigation APIs that only the platform library may touch. */
const BROWSER_GLOBALS = ["localStorage", "sessionStorage", "indexedDB"];
const BROWSER_ROOTS = ["window", "globalThis", "self"];

const restrictedImportMessage = (what, where) =>
  `${what} may only be imported in ${where} (PL-001 2.4-2.8).`;

/**
 * Builds the rule settings for one area.
 * @param {{capacitor?: boolean, electron?: boolean, browserApis?: boolean,
 *   httpClient?: boolean, testing?: boolean, angular?: boolean, uiKit?: boolean}} allow
 */
const restrictionRules = (allow) => {
  const paths = [];
  const patterns = [];
  const syntax = [];

  // Any @supabase/* import is forbidden everywhere in the frontend.
  patterns.push({
    group: ["@supabase/*", "@supabase/**"],
    message:
      "The frontend must not import @supabase/*; use the AuthAdapter and the Gateway (PL-001 2.5).",
  });
  syntax.push({
    selector: "ImportExpression[source.value=/^@supabase\\//]",
    message: "The frontend must not import @supabase/* (PL-001 2.5).",
  });

  if (!allow.capacitor) {
    patterns.push({
      group: ["@capacitor/*", "@capacitor/**"],
      message: restrictedImportMessage(
        "@capacitor/*",
        `${PLATFORM} and apps/frontend/mobile`,
      ),
    });
    syntax.push({
      selector: "ImportExpression[source.value=/^@capacitor\\//]",
      message: restrictedImportMessage(
        "@capacitor/*",
        `${PLATFORM} and apps/frontend/mobile`,
      ),
    });
  }
  if (!allow.electron) {
    paths.push({
      name: "electron",
      message: restrictedImportMessage("electron", "apps/frontend/desktop"),
    });
    patterns.push({
      group: ["electron/**"],
      message: restrictedImportMessage("electron", "apps/frontend/desktop"),
    });
    syntax.push({
      selector: "ImportExpression[source.value=/^electron(\\/|$)/]",
      message: restrictedImportMessage("electron", "apps/frontend/desktop"),
    });
  }
  if (!allow.httpClient) {
    paths.push({
      name: "@angular/common/http",
      importNames: ["HttpClient"],
      message:
        "Use the API_Client; HttpClient is allowed only in libs/frontend/core/api (PL-001 2.6).",
    });
  }
  if (!allow.testing) {
    patterns.push({
      group: [
        "@pantryloop/frontend/shared/testing",
        "@pantryloop/frontend/shared/testing/**",
        "**/frontend/shared/testing",
        "**/frontend/shared/testing/**",
        "**/shared/testing",
        "**/shared/testing/**",
      ],
      message:
        "libs/frontend/shared/testing may only be imported from test files (*.test.ts, *.spec.ts, e2e) (PL-001 2.7).",
    });
  }
  if (!allow.uiKit) {
    const kitMessage =
      "@angular/material and @angular/cdk may only be imported in libs/frontend/shared/ui; use the shared/ui wrappers (PL-001 9.5).";
    patterns.push({
      group: [
        "@angular/material",
        "@angular/material/**",
        "@angular/cdk",
        "@angular/cdk/**",
      ],
      message: kitMessage,
    });
    syntax.push({
      selector:
        "ImportExpression[source.value=/^@angular\\/(material|cdk)(\\/|$)/]",
      message: kitMessage,
    });
  }
  if (!allow.angular) {
    patterns.push({
      group: ["@angular/*", "@angular/**"],
      message:
        "@angular/* is forbidden in the desktop-contract entry point and apps/frontend/desktop (PL-001 2.8).",
    });
    syntax.push({
      selector: "ImportExpression[source.value=/^@angular\\//]",
      message: "@angular/* is forbidden here (PL-001 2.8).",
    });
  }

  const rules = {
    "no-restricted-imports": ["error", { paths, patterns }],
  };

  if (!allow.browserApis) {
    const apiMessage =
      "Direct browser storage, cookie and navigation APIs are allowed only in libs/frontend/core/platform (PL-001 2.4).";
    rules["no-restricted-globals"] = [
      "error",
      ...BROWSER_GLOBALS.map((name) => ({ name, message: apiMessage })),
    ];
    rules["no-restricted-properties"] = [
      "error",
      ...BROWSER_ROOTS.flatMap((object) => [
        ...BROWSER_GLOBALS.map((property) => ({
          object,
          property,
          message: apiMessage,
        })),
        { object, property: "open", message: apiMessage },
      ]),
      { object: "document", property: "cookie", message: apiMessage },
    ];
    const rootPattern = `/^(${BROWSER_ROOTS.join("|")})$/`;
    syntax.push(
      // location = x, location.href = x (bare global)
      {
        selector:
          "AssignmentExpression[left.type='Identifier'][left.name='location']",
        message: apiMessage,
      },
      {
        selector: "AssignmentExpression[left.object.name='location']",
        message: apiMessage,
      },
      // window.location = x, window.location.href = x
      {
        selector: `AssignmentExpression[left.object.name=${rootPattern}][left.property.name='location']`,
        message: apiMessage,
      },
      {
        selector: `AssignmentExpression[left.object.object.name=${rootPattern}][left.object.property.name='location']`,
        message: apiMessage,
      },
      // location.assign()/replace() and window.location.assign()/replace()
      {
        selector:
          "CallExpression[callee.object.name='location'][callee.property.name=/^(assign|replace)$/]",
        message: apiMessage,
      },
      {
        selector: `CallExpression[callee.object.object.name=${rootPattern}][callee.object.property.name='location'][callee.property.name=/^(assign|replace)$/]`,
        message: apiMessage,
      },
      // bare open(...)
      {
        selector: "CallExpression[callee.name='open']",
        message: apiMessage,
      },
    );
  }

  if (allow.browserApis) {
    // Flat config merges rules across blocks, so an exemption must switch the rules off.
    rules["no-restricted-globals"] = "off";
    rules["no-restricted-properties"] = "off";
  }

  if (syntax.length > 0) {
    rules["no-restricted-syntax"] = ["error", ...syntax];
  }
  return rules;
};

/** Areas with exemptions, ordered from general to specific. */
const RESTRICTION_AREAS = [
  { files: FRONTEND_TS_FILES, allow: {} },
  {
    files: [`${PLATFORM}/**/*.ts`],
    allow: { capacitor: true, browserApis: true },
  },
  { files: ["apps/frontend/mobile/**/*.ts"], allow: { capacitor: true } },
  {
    files: ["libs/frontend/core/api/**/*.ts"],
    allow: { httpClient: true },
  },
  {
    files: ["libs/frontend/shared/testing/**/*.ts"],
    allow: { testing: true },
  },
  {
    files: ["libs/frontend/shared/ui/**/*.ts"],
    allow: { uiKit: true },
  },
];

const restrictionConfig = [];
for (const { files, allow } of RESTRICTION_AREAS) {
  const base = { angular: true, ...allow };
  restrictionConfig.push({ files, rules: restrictionRules(base) });
}
// Desktop-only: no @angular/* in apps/frontend/desktop and the desktop-contract entry point.
restrictionConfig.push(
  {
    files: ["apps/frontend/desktop/**/*.ts"],
    rules: restrictionRules({ electron: true }),
  },
  {
    files: [`${DESKTOP_CONTRACT}/**/*.ts`],
    rules: restrictionRules({
      capacitor: true,
      browserApis: true,
      angular: false,
    }),
  },
);
// Test files may import the Test_Kit. Re-apply each area's rules with testing allowed.
for (const { files, allow } of RESTRICTION_AREAS) {
  const base = { angular: true, testing: true, ...allow };
  restrictionConfig.push({
    files: files.flatMap((area) =>
      TEST_FILES.map((test) =>
        area.endsWith("/**/*.ts") ? area.replace("/**/*.ts", `/${test}`) : test,
      ),
    ),
    rules: restrictionRules(base),
  });
}
restrictionConfig.push(
  {
    files: [
      "apps/frontend/desktop/**/*.test.ts",
      "apps/frontend/desktop/**/*.spec.ts",
    ],
    rules: restrictionRules({ electron: true, testing: true }),
  },
  {
    files: [
      `${DESKTOP_CONTRACT}/**/*.test.ts`,
      `${DESKTOP_CONTRACT}/**/*.spec.ts`,
    ],
    rules: restrictionRules({
      capacitor: true,
      browserApis: true,
      testing: true,
      angular: false,
    }),
  },
);
export const frontendConfig = [
  {
    // Extracts inline `template:` strings from components so the template rules apply to them.
    files: FRONTEND_TS_FILES,
    processor: angular.processInlineTemplates,
  },
  ...angular.configs.templateAccessibility.map((entry) => ({
    ...entry,
    files: FRONTEND_TEMPLATE_FILES,
    ...(entry.rules ? { rules: errorOnly(entry.rules) } : {}),
  })),
  ...restrictionConfig,
  {
    // Angular has no global change-detection default, so lint enforces OnPush on every component
    // (PL-001 Requirement 5.3). Test files declare throwaway host components and are exempt.
    files: FRONTEND_TS_FILES,
    ignores: TEST_FILES,
    languageOptions: { parser: tseslint.parser },
    plugins: { "@angular-eslint": angular.tsPlugin },
    rules: {
      "@angular-eslint/prefer-on-push-component-change-detection": "error",
    },
  },
];
