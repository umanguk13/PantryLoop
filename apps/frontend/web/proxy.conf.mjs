// Dev-server proxy (development serve profile only, PL-001 task 28.3, Requirement 4.9).
// Answers `/config.json` with the developer-local, git-ignored `config.development.json`
// (created from `config.example.json` by `nx run web:prepare:config`, which `nx serve web` runs
// first). The file is read on every request, so edits apply without a restart. It is never
// copied into any build output; production deployments supply their own `config.json`.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const localConfig = fileURLToPath(
  new URL("./config.development.json", import.meta.url),
);

export default {
  "/config.json": {
    // Never contacted: `bypass` always answers. Vite requires a target.
    target: "http://127.0.0.1:9",
    bypass(_req, res) {
      let body;
      try {
        body = readFileSync(localConfig);
      } catch {
        // The Config_Loader shows the configuration-error page for MISSING.
        res.statusCode = 404;
        res.end();
        return "/config.json";
      }
      res.statusCode = 200;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Cache-Control", "no-store");
      res.end(body);
      return "/config.json";
    },
  },
};
