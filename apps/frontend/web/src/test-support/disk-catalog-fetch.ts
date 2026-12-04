import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { CatalogFetch } from "@pantryloop/frontend/core/i18n";

/**
 * Test-only. Serves the real translation catalogs from `libs/frontend/core/i18n/src/assets`, as the
 * build output does. The web project's tests run with its directory as the working directory.
 */
export const diskCatalogFetch: CatalogFetch = async (url) => {
  const root = join(process.cwd(), "../../../libs/frontend/core/i18n/src");
  return new Response(await readFile(join(root, url), "utf8"));
};
