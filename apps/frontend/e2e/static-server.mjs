// Minimal static server for the production web build (PL-001 task 28.6, extended by task 42.1).
// Serves `dist/apps/frontend/web/browser` with an SPA fallback to index.html. A path that looks
// like a file (has an extension) and does not exist is a real 404, so a missing `config.json` is
// never answered with index.html. The tests control `config.json` through Playwright routes.
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize, resolve, sep } from "node:path";

const root = resolve(
  process.env.PL_E2E_WEB_ROOT ?? "../../../dist/apps/frontend/web/browser",
);
const port = Number(process.env.PL_E2E_PORT ?? 4300);

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

// Opt-in (PL-001 task 44.7): when set, `/config.json` is answered with this JSON text, the same
// way the Playwright routes do for the E2E suite. Unset, a missing config.json is a real 404.
const mockConfig = process.env.PL_E2E_MOCK_CONFIG;

async function fileOrNull(path) {
  try {
    return (await stat(path)).isFile() ? path : null;
  } catch {
    return null;
  }
}

const server = createServer(async (req, res) => {
  const pathname = decodeURIComponent(
    new URL(req.url ?? "/", "http://localhost").pathname,
  );
  if (mockConfig !== undefined && pathname === "/config.json") {
    res.writeHead(200, {
      "content-type": TYPES[".json"],
      "cache-control": "no-store",
    });
    res.end(mockConfig);
    return;
  }
  const candidate = normalize(join(root, pathname));
  if (candidate !== root && !candidate.startsWith(root + sep)) {
    res.writeHead(403).end();
    return;
  }
  let file = await fileOrNull(candidate);
  if (file === null && extname(pathname) === "") {
    file = await fileOrNull(join(root, "index.html"));
  }
  if (file === null) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, {
    "content-type": TYPES[extname(file)] ?? "application/octet-stream",
    "cache-control": "no-store",
  });
  res.end(await readFile(file));
});

server.listen(port, "127.0.0.1", () => {
  console.log(`E2E static server on http://127.0.0.1:${port} serving ${root}`);
});
