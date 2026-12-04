import { createConnection } from "node:net";
import type { DependencyCheck } from "./health.ts";

export interface TcpDependencyOptions {
  /** Name shown in the /ready report, for example "database". */
  readonly name: string;
  /** Connection URL from the environment. When unset the dependency is not configured and no check is created. */
  readonly url: string | undefined;
  /** Port used when the URL has none. */
  readonly defaultPort: number;
  /** Critical dependencies fail readiness. Others report degraded. */
  readonly critical: boolean;
  readonly timeoutMs?: number;
}

/**
 * Readiness check that opens a TCP connection to the host and port of a
 * connection URL, then closes it. It does not authenticate, so it proves
 * reachability only. Real clients replace it when they land (PostgreSQL in
 * task 16, RabbitMQ in task 11). The URL, which can contain credentials, is
 * never logged or returned. Returns undefined when the URL is not set.
 */
export function tcpDependencyCheck(
  options: TcpDependencyOptions,
): DependencyCheck | undefined {
  if (options.url === undefined || options.url === "") return undefined;
  const parsed = new URL(options.url);
  // URL keeps the brackets of an IPv6 literal, net.connect does not want them.
  const host = parsed.hostname.replace(/^\[|\]$/g, "");
  const port = parsed.port === "" ? options.defaultPort : Number(parsed.port);
  const timeoutMs = options.timeoutMs ?? 1500;
  return {
    name: options.name,
    critical: options.critical,
    check: () =>
      new Promise<boolean>((resolve) => {
        const socket = createConnection({ host, port });
        const finish = (healthy: boolean): void => {
          socket.destroy();
          resolve(healthy);
        };
        socket.setTimeout(timeoutMs, () => finish(false));
        socket.once("connect", () => finish(true));
        socket.once("error", () => finish(false));
      }),
  };
}
