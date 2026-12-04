import type { Server } from "node:http";
import type { Logger } from "./logger.ts";

export type ShutdownHook = {
  readonly name: string;
  readonly run: () => Promise<void> | void;
};

export interface GracefulShutdownOptions {
  readonly server?: Pick<Server, "close" | "closeIdleConnections">;
  readonly logger: Logger;
  /** Run in reverse registration order after the server stops accepting connections. */
  readonly hooks?: readonly ShutdownHook[];
  readonly timeoutMs?: number;
  readonly signals?: readonly NodeJS.Signals[];
  readonly exit?: (code: number) => void;
  /** Where signal handlers attach. Defaults to process. */
  readonly signalSource?: Pick<NodeJS.Process, "on" | "off">;
}

export interface GracefulShutdown {
  /** True once shutdown started. Feed this to the readiness probe. */
  isShuttingDown(): boolean;
  /** Idempotent. Resolves with the exit code used. */
  shutdown(reason: string): Promise<number>;
  /** Remove signal handlers. */
  dispose(): void;
}

/**
 * Stop accepting connections, run hooks (close DB, broker) and exit.
 * A hook failure is logged and does not stop the remaining hooks, but the exit
 * code becomes 1. A timeout forces exit code 1.
 */
export function registerGracefulShutdown(
  options: GracefulShutdownOptions,
): GracefulShutdown {
  const { logger } = options;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const exit = options.exit ?? ((code: number) => process.exit(code));
  const source = options.signalSource ?? process;
  const signals = options.signals ?? ["SIGTERM", "SIGINT"];
  let started: Promise<number> | undefined;

  const closeServer = (): Promise<void> =>
    new Promise((resolve, reject) => {
      const server = options.server;
      if (!server) {
        resolve();
        return;
      }
      server.close((error) => (error ? reject(error) : resolve()));
      server.closeIdleConnections();
    });

  const drain = async (): Promise<number> => {
    let code = 0;
    try {
      await closeServer();
    } catch (error) {
      code = 1;
      logger.error("Server close failed", { err: error });
    }
    for (const hook of [...(options.hooks ?? [])].reverse()) {
      try {
        await hook.run();
      } catch (error) {
        code = 1;
        logger.error("Shutdown hook failed", { hook: hook.name, err: error });
      }
    }
    return code;
  };

  const shutdown = (reason: string): Promise<number> => {
    started ??= (async () => {
      logger.info("Shutting down", { reason });
      let timer: NodeJS.Timeout | undefined;
      const timedOut = new Promise<number>((resolve) => {
        timer = setTimeout(() => {
          logger.error("Shutdown timed out", { timeoutMs });
          resolve(1);
        }, timeoutMs);
        timer.unref();
      });
      const code = await Promise.race([drain(), timedOut]);
      clearTimeout(timer);
      logger.info("Shutdown complete", { code });
      exit(code);
      return code;
    })();
    return started;
  };

  const handlers = signals.map((signal) => {
    const handler = (): void => {
      void shutdown(signal);
    };
    source.on(signal, handler);
    return [signal, handler] as const;
  });

  return {
    isShuttingDown: () => started !== undefined,
    shutdown,
    dispose: () => {
      for (const [signal, handler] of handlers) source.off(signal, handler);
    },
  };
}
