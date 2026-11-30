/**
 * Disclosure_Response handling (Requirements 18.8, 29.4). A response carrying
 * `Cache-Control: no-store` is a Disclosure_Response. It goes to the requesting component only.
 * The client never writes it to a cache, store, log or Telemetry_Port event, and never shares it
 * between callers (see dedupe-interceptor.ts).
 *
 * The marked response keeps `body` as a non-enumerable property with a redacting `toJSON`, so
 * serialization, spreading, `Object.entries` and console inspection of the response object do not
 * expose the body by accident. Callers read `response.body` explicitly and hold it in component
 * memory only.
 */
import type { ApiResponse } from "./api-client.ts";

export const DISCLOSURE_REDACTED = "[disclosure-redacted]";

/** A response the API_Client treats as private to its caller. */
export interface DisclosureResponse<T = unknown> extends ApiResponse<T> {
  readonly disclosure: true;
}

/** True when the lower-case header map carries a `no-store` Cache-Control directive. */
export const hasNoStore = (
  headers: Readonly<Record<string, string>>,
): boolean => {
  const value = headers["cache-control"];
  if (typeof value !== "string") return false;
  return value
    .split(",")
    .some(
      (directive) =>
        directive.trim().toLowerCase().split("=")[0]?.trim() === "no-store",
    );
};

export const isDisclosureResponse = <T>(
  response: ApiResponse<T>,
): response is DisclosureResponse<T> =>
  (response as Partial<DisclosureResponse<T>>).disclosure === true;

/** Returns the response unchanged unless it carries `no-store`; then returns a marked copy. */
export const markDisclosure = <T>(response: ApiResponse<T>): ApiResponse<T> => {
  if (isDisclosureResponse(response) || !hasNoStore(response.headers))
    return response;
  const { status, body, correlationId } = response;
  const marked = {
    status,
    // Header values are not private data. Cache-Control is kept so callers can see why it is marked.
    headers: response.headers,
    disclosure: true as const,
    ...(correlationId === undefined ? {} : { correlationId }),
  };
  Object.defineProperty(marked, "body", {
    value: body,
    enumerable: false,
    writable: false,
    configurable: false,
  });
  Object.defineProperty(marked, "toJSON", {
    value: () => ({ status, disclosure: true, body: DISCLOSURE_REDACTED }),
    enumerable: false,
  });
  return marked as unknown as ApiResponse<T>;
};
