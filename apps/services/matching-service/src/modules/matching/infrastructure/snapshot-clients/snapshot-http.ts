import type { ServiceIdentitySigner } from "@pantryloop/backend-common";
import { SnapshotSourceError } from "../../application/ports/snapshot-source.ts";

/** Caller name in the service token. `matching-service` is registered in `libs/contracts/schemas/service-scopes.json`. */
export const MATCHING_SERVICE_CALLER = "matching-service";

export interface SnapshotHttpOptions {
  /** Base URL of the owning service on the private network, for example `http://organization-service:3001`. */
  readonly baseUrl: string;
  /** Service token signer from `@pantryloop/backend-common` (same mechanism as the gateway's token issuer). */
  readonly signer: Pick<ServiceIdentitySigner, "sign">;
  /** Lifetime of each short-lived service token, in seconds. */
  readonly tokenTtlSeconds: number;
  /** Per-request timeout. */
  readonly timeoutMs: number;
  /** Injected for tests. Defaults to the global `fetch`. */
  readonly fetch?: typeof fetch;
}

export interface SnapshotRoute {
  readonly path: string;
  readonly audience: string;
  readonly scope: string;
}

/**
 * One authenticated `GET` of a snapshot page. Every failure (network, timeout, non-2xx, non-JSON) becomes a
 * `SnapshotSourceError` with a stable code and no response body, so nothing the owner returns reaches a log.
 */
export async function getSnapshotJson(
  options: SnapshotHttpOptions,
  route: SnapshotRoute,
  cursor: string | null,
  limit: number,
): Promise<unknown> {
  const url = new URL(route.path, options.baseUrl);
  url.searchParams.set("limit", String(limit));
  if (cursor !== null) url.searchParams.set("cursor", cursor);
  const doFetch = options.fetch ?? fetch;
  let response: Response;
  try {
    const token = await options.signer.sign(
      {
        caller: MATCHING_SERVICE_CALLER,
        audience: route.audience,
        scopes: [route.scope],
      },
      options.tokenTtlSeconds,
    );
    response = await doFetch(url, {
      method: "GET",
      headers: { authorization: `Bearer ${token}`, accept: "application/json" },
      signal: AbortSignal.timeout(options.timeoutMs),
    });
  } catch {
    throw new SnapshotSourceError(
      "SNAPSHOT_SOURCE_UNAVAILABLE",
      "The snapshot API could not be reached",
    );
  }
  if (!response.ok) {
    throw new SnapshotSourceError(
      "SNAPSHOT_SOURCE_UNAVAILABLE",
      `The snapshot API answered ${String(response.status)}`,
    );
  }
  try {
    return (await response.json()) as unknown;
  } catch {
    throw new SnapshotSourceError(
      "SNAPSHOT_SOURCE_INVALID",
      "The snapshot API answered with a body that is not JSON",
    );
  }
}
