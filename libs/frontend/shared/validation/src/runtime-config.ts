import { z } from "zod";
import type { RuntimeConfig } from "@pantryloop/frontend/shared/models";

const localeSchema = z.enum(["en", "gu", "hi"]);

/** Zod schema for the runtime configuration document (design.md, Data Models). */
export const runtimeConfigSchema = z
  .object({
    apiBaseUrl: z.string().min(1),
    environmentName: z.enum(["development", "staging", "production"]),
    defaultLocale: localeSchema,
    enabledLocales: z.array(localeSchema).min(1),
    defaultTimeZone: z.string().min(1),
    featureFlags: z.record(z.string(), z.boolean()),
  })
  .strict()
  .refine((c) => c.enabledLocales.includes(c.defaultLocale), {
    path: ["defaultLocale"],
    message: "defaultLocale must be one of enabledLocales",
  });

// Compile-time check that the schema output and the RuntimeConfig type stay assignable both ways.
type Mutable<T> = {
  -readonly [K in keyof T]: T[K] extends readonly (infer U)[] ? U[] : T[K];
};
type SchemaOutput = z.infer<typeof runtimeConfigSchema>;
const _schemaToType = (v: SchemaOutput): RuntimeConfig => v;
const _typeToSchema = (v: RuntimeConfig): Mutable<SchemaOutput> => ({
  ...v,
  enabledLocales: [...v.enabledLocales],
  featureFlags: { ...v.featureFlags },
});
void _schemaToType;
void _typeToSchema;

export type RuntimeConfigParseResult =
  | { readonly ok: true; readonly config: RuntimeConfig }
  | {
      readonly ok: false;
      readonly issues: readonly {
        readonly path: string;
        readonly message: string;
      }[];
    };

/** Validates untrusted runtime config. Issue messages never echo the rejected values. */
export function parseRuntimeConfig(input: unknown): RuntimeConfigParseResult {
  const result = runtimeConfigSchema.safeParse(input);
  if (result.success) return { ok: true, config: result.data };
  return {
    ok: false,
    issues: result.error.issues.map((i) => ({
      path: i.path.map(String).join("."),
      message: i.message,
    })),
  };
}
