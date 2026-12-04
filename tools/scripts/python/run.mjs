// Runs `python <args>` with the AI service virtual environment when it exists.
// Usage (from the service directory): node ../../tools/scripts/python/run.mjs -m pytest
// Picks, in order: $PANTRYLOOP_PYTHON, .venv in the current directory, python3/python on PATH
// (CI installs Python 3.13 with actions/setup-python, so PATH python is the right one there).
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

export function pickPython(
  cwd = process.cwd(),
  platform = process.platform,
  env = process.env,
) {
  if (env.PANTRYLOOP_PYTHON) return env.PANTRYLOOP_PYTHON;
  const venv =
    platform === "win32"
      ? join(cwd, ".venv", "Scripts", "python.exe")
      : join(cwd, ".venv", "bin", "python");
  if (existsSync(venv)) return venv;
  return platform === "win32" ? "python" : "python3";
}

if (process.argv[1]?.endsWith("run.mjs")) {
  const python = pickPython();
  const result = spawnSync(python, process.argv.slice(2), { stdio: "inherit" });
  if (result.error) {
    console.error(`Cannot run ${python}: ${result.error.message}`);
    process.exit(1);
  }
  process.exit(result.status ?? 1);
}
