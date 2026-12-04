import {
  correlationIdMiddleware,
  createLogger,
  errorHandler,
} from "@pantryloop/backend-common";
import express from "express";
import type { Express } from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";

/** Express app with the shared correlation and error handlers around `mount`. */
export function buildApp(mount: (app: Express) => void): Express {
  const app = express();
  app.use(correlationIdMiddleware());
  mount(app);
  app.use(
    errorHandler(
      createLogger({
        service: "matching-service",
        level: "error",
        write: () => undefined,
      }),
    ),
  );
  return app;
}

export interface CallResult {
  readonly status: number;
  readonly text: string;
  readonly code: string | undefined;
}

/** Starts the app on a random port, issues one GET and closes the server. */
export async function call(
  app: Express,
  path: string,
  headers: Record<string, string> = {},
  method: "GET" | "POST" = "GET",
): Promise<CallResult> {
  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  try {
    const { port } = server.address() as AddressInfo;
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers,
    });
    const text = await res.text();
    let code: string | undefined;
    try {
      const body = JSON.parse(text) as { error?: { code?: string } };
      code = body.error?.code;
    } catch {
      code = undefined;
    }
    return { status: res.status, text, code };
  } finally {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
}

export const bearer = (token: string): Record<string, string> => ({
  authorization: `Bearer ${token}`,
});
