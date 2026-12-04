import { z } from "zod";

/** Variables every Node service shares (design.md, environment variable inventory). */
export const baseConfigSchema = z.object({
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),
  LOG_LEVEL: z
    .enum(["debug", "info", "warn", "error", "silent"])
    .default("info"),
  SERVICE_NAME: z
    .string()
    .regex(/^[a-z][a-z0-9-]{1,62}$/, "must be a lower-case kebab-case name"),
  PORT: z.coerce.number().int().min(1).max(65535),
  METRICS_ENABLED: z
    .enum(["true", "false"])
    .default("true")
    .transform((value) => value === "true"),
});

export type BaseConfig = z.infer<typeof baseConfigSchema>;

/**
 * Thrown when configuration is invalid. Lists variable names and rules only,
 * never the supplied values, because values can be secrets.
 */
export class ConfigError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(`Invalid configuration: ${issues.join("; ")}`);
    this.name = "ConfigError";
    this.issues = issues;
  }
}

/** Validate an environment against a schema. Throws ConfigError when invalid. */
export function loadConfig<S extends z.ZodType>(
  schema: S,
  env: Readonly<Record<string, string | undefined>> = process.env,
): z.output<S> {
  const parsed = schema.safeParse(env);
  if (parsed.success) return parsed.data;
  throw new ConfigError(
    parsed.error.issues.map(
      (issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`,
    ),
  );
}

export interface StartupFailureOptions {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly exit?: (code: number) => never;
  readonly write?: (line: string) => void;
}

/**
 * Startup helper: invalid configuration blocks startup. Writes one JSON line
 * with the failing variable names and exits with code 1.
 */
export function loadConfigOrExit<S extends z.ZodType>(
  schema: S,
  options: StartupFailureOptions = {},
): z.output<S> {
  const exit = options.exit ?? ((code: number) => process.exit(code));
  const write =
    options.write ?? ((line: string) => process.stderr.write(`${line}\n`));
  try {
    return loadConfig(schema, options.env);
  } catch (error) {
    const issues = error instanceof ConfigError ? error.issues : ["unknown"];
    write(
      JSON.stringify({
        level: "error",
        time: new Date().toISOString(),
        msg: "Invalid configuration, refusing to start",
        issues,
      }),
    );
    return exit(1);
  }
}
