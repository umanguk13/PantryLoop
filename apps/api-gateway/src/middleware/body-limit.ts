import { AppError } from "@pantryloop/backend-common";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import { Transform } from "node:stream";
import type { Readable } from "node:stream";
import { routeEntryOf } from "../authorization/route-registry.ts";
import type { BodyClass } from "../authorization/route-registry.ts";

/**
 * Streaming body limit for upload classes (R51, A1.D5).
 *
 * Runs after authz, so the registry entry is known. For `upload-*` classes the body is never
 * parsed or buffered: this middleware checks `Content-Length` early, then wraps the request
 * stream in a byte counter that fails with PAYLOAD_TOO_LARGE (413) the moment the limit is
 * crossed. The proxy sends the counted stream downstream. `default` class routes (JSON) are
 * left to `express.json` (task 6.1) and pass through unchanged.
 */

/** Body classes that are streamed instead of parsed. */
export type StreamedBodyClass = Exclude<BodyClass, "default">;

export const isStreamedBodyClass = (
  bodyClass: BodyClass,
): bodyClass is StreamedBodyClass => bodyClass !== "default";

/** Per-class limits in bytes, already resolved (an unset override equals the default). */
export type BodyLimits = Readonly<Record<StreamedBodyClass, number>>;

/** The subset of ServiceConfig this module reads. */
export interface BodyLimitConfig {
  readonly BODY_LIMIT_DEFAULT_BYTES?: number | undefined;
  readonly BODY_LIMIT_UPLOAD_DOCUMENT_BYTES?: number | undefined;
  readonly BODY_LIMIT_UPLOAD_IMAGE_BYTES?: number | undefined;
  readonly BODY_LIMIT_UPLOAD_EVIDENCE_BYTES?: number | undefined;
}

/** Resolve the limit of each upload class. An unset override uses `defaultBytes` (R51). */
export function resolveBodyLimits(
  config: BodyLimitConfig,
  defaultBytes: number,
): BodyLimits {
  return {
    "upload-document": config.BODY_LIMIT_UPLOAD_DOCUMENT_BYTES ?? defaultBytes,
    "upload-image": config.BODY_LIMIT_UPLOAD_IMAGE_BYTES ?? defaultBytes,
    "upload-evidence": config.BODY_LIMIT_UPLOAD_EVIDENCE_BYTES ?? defaultBytes,
  };
}

const METHODS_WITH_BODY = new Set(["POST", "PUT", "PATCH"]);

const payloadTooLarge = (): AppError =>
  new AppError(
    413,
    "PAYLOAD_TOO_LARGE",
    "The request body exceeds the allowed size.",
  );

/** The limited request body the proxy forwards. */
export interface LimitedBody {
  readonly stream: Readable;
  /** True once the limit was crossed while streaming. */
  readonly exceeded: () => boolean;
}

const LIMITED_BODY_LOCALS_KEY = "limitedBody";

/** The limited body stream recorded for this request, or undefined (no stream to forward). */
export function limitedBodyOf(res: {
  readonly locals: Record<string, unknown>;
}): LimitedBody | undefined {
  return res.locals[LIMITED_BODY_LOCALS_KEY] as LimitedBody | undefined;
}

/**
 * The connection is closed after the answer because the unread rest of an oversized body
 * must not be drained into memory or to disk. Destroying the request earlier would also kill
 * the socket before the 413 could be written.
 */
function closeAfterResponse(req: Request, res: Response): void {
  res.setHeader("Connection", "close");
  res.once("finish", () => {
    req.destroy();
  });
}

export function bodyLimit(limits: BodyLimits): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    const entry = routeEntryOf(res);
    if (
      entry === undefined ||
      !isStreamedBodyClass(entry.bodyClass) ||
      !METHODS_WITH_BODY.has(req.method)
    ) {
      next();
      return;
    }
    const limit = limits[entry.bodyClass];

    // Early check. A malformed Content-Length is left to Node's parser, which rejects it.
    const declared = req.headers["content-length"];
    if (declared !== undefined && /^\d+$/.test(declared)) {
      if (Number(declared) > limit) {
        closeAfterResponse(req, res);
        next(payloadTooLarge());
        return;
      }
    }

    let seen = 0;
    let exceeded = false;
    const counter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        seen += chunk.length;
        if (seen > limit) {
          exceeded = true;
          callback(payloadTooLarge());
          return;
        }
        callback(null, chunk);
      },
    });
    counter.once("error", () => {
      // Stop reading the remainder. The connection is closed after the response.
      req.unpipe(counter);
      closeAfterResponse(req, res);
    });
    req.once("error", (error) => {
      counter.destroy(error);
    });
    req.once("aborted", () => {
      counter.destroy(new Error("Request aborted by the client."));
    });
    // Any answer sent before the body was fully read (413, or a proxy error such as 404/503)
    // must not leave the client uploading into a stalled stream: cut the connection.
    res.once("finish", () => {
      if (!req.complete) req.destroy();
    });
    req.pipe(counter);

    const limited: LimitedBody = { stream: counter, exceeded: () => exceeded };
    res.locals[LIMITED_BODY_LOCALS_KEY] = limited;
    next();
  };
}

export { payloadTooLarge };
