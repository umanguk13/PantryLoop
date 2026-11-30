/**
 * Config_Loader (Requirements 4.1, 4.2, 4.3, 4.7). Fetches `config.json` from the same origin,
 * validates it with the shared Zod schema and returns the typed Runtime_Config.
 *
 * It never logs, and its failure result carries only a fixed reason code. Neither the response
 * body nor a validation issue (which names configuration keys) leaves this module, so nothing
 * from a rejected file can reach the error page or the console.
 */
import type { RuntimeConfig } from "@pantryloop/frontend/shared/models";
import { parseRuntimeConfig } from "@pantryloop/frontend/shared/validation";

/** Relative URL, resolved against `<base href>`. The deployment supplies the file, never the bundle. */
export const CONFIG_URL = "config.json";

/** Proposal: 10 s. A hung config request must not leave a blank page. */
export const CONFIG_TIMEOUT_MS = 10_000;

export type ConfigFailureReason =
  "MISSING" | "UNREACHABLE" | "TIMEOUT" | "INVALID";

export type ConfigLoadResult =
  | { readonly ok: true; readonly config: RuntimeConfig }
  | { readonly ok: false; readonly reason: ConfigFailureReason };

export interface ConfigLoaderOptions {
  readonly fetchFn?: typeof fetch;
  readonly url?: string;
  readonly timeoutMs?: number;
}

const TIMED_OUT = Symbol("timed-out");

export async function loadRuntimeConfig(
  options: ConfigLoaderOptions = {},
): Promise<ConfigLoadResult> {
  const fetchFn = options.fetchFn ?? ((...args) => fetch(...args));
  const url = options.url ?? CONFIG_URL;
  const timeoutMs = options.timeoutMs ?? CONFIG_TIMEOUT_MS;

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(TIMED_OUT);
    }, timeoutMs);
  });

  try {
    // The race also covers a fetch implementation that ignores the abort signal.
    const outcome = await Promise.race([
      readJson(fetchFn, url, controller.signal),
      timeout,
    ]);
    if (outcome === TIMED_OUT) return { ok: false, reason: "TIMEOUT" };
    if (outcome.kind !== "body") return { ok: false, reason: outcome.kind };

    const parsed = parseRuntimeConfig(outcome.body);
    return parsed.ok
      ? { ok: true, config: parsed.config }
      : { ok: false, reason: "INVALID" };
  } finally {
    clearTimeout(timer);
  }
}

type ReadOutcome =
  | { readonly kind: "body"; readonly body: unknown }
  | { readonly kind: "MISSING" | "UNREACHABLE" | "INVALID" | "TIMEOUT" };

async function readJson(
  fetchFn: typeof fetch,
  url: string,
  signal: AbortSignal,
): Promise<ReadOutcome> {
  let response: Response;
  try {
    response = await fetchFn(url, {
      cache: "no-store",
      credentials: "omit",
      headers: { Accept: "application/json" },
      signal,
    });
  } catch {
    return { kind: signal.aborted ? "TIMEOUT" : "UNREACHABLE" };
  }
  if (response.status === 404) return { kind: "MISSING" };
  if (!response.ok) return { kind: "UNREACHABLE" };
  try {
    return { kind: "body", body: (await response.json()) as unknown };
  } catch {
    return { kind: signal.aborted ? "TIMEOUT" : "INVALID" };
  }
}
