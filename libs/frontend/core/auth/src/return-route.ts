/**
 * Return route: where to send the user after sign-in (Requirements 16.11, 17.2, 6.8).
 *
 * The value lives only in this in-memory signal. It is never written to storage, the URL, query
 * parameters, fragments or `history.state`. Only same-origin relative paths are accepted.
 */
import { Injectable, signal, type Signal } from "@angular/core";

const PROBE_ORIGIN = "http://return-route.invalid";
const MAX_DECODE_ROUNDS = 3;
// Control characters, including tab and newline, which browsers strip while parsing URLs.
// eslint-disable-next-line no-control-regex -- rejecting control characters is the purpose
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

function isUnsafeShape(value: string): boolean {
  return (
    !value.startsWith("/") ||
    value.startsWith("//") ||
    value.includes("\\") ||
    CONTROL_CHARACTERS.test(value)
  );
}

/**
 * True only for a same-origin relative path: a single leading `/`, no `//` or `/\` prefix, no
 * backslash, no scheme or authority, no control characters, and none of those hidden behind
 * percent-encoding (checked after repeated decoding). Malformed percent-encoding is rejected.
 */
export function isSafeReturnRoute(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0) return false;
  let current = value;
  for (let round = 0; round <= MAX_DECODE_ROUNDS; round += 1) {
    if (isUnsafeShape(current)) return false;
    let decoded: string;
    try {
      decoded = decodeURIComponent(current);
    } catch {
      return false;
    }
    if (decoded === current) break;
    current = decoded;
    if (round === MAX_DECODE_ROUNDS) return false; // still changing: refuse deeply nested encoding
  }
  try {
    return new URL(value, PROBE_ORIGIN).origin === PROBE_ORIGIN;
  } catch {
    return false;
  }
}

// @no-session-data: a same-origin path that must survive session end so sign-in can redirect; holds no user identity or data
@Injectable({ providedIn: "root" })
export class ReturnRouteStore {
  private readonly current = signal<string | null>(null);

  /** The pending return route, or `null`. Read-only. */
  readonly route: Signal<string | null> = this.current.asReadonly();

  /** Stores `path` when it is a safe relative path. Returns false and keeps the old value otherwise. */
  set(path: unknown): boolean {
    if (!isSafeReturnRoute(path)) return false;
    this.current.set(path);
    return true;
  }

  /** Returns the pending return route and clears it. */
  consume(): string | null {
    const value = this.current();
    this.current.set(null);
    return value;
  }

  clear(): void {
    this.current.set(null);
  }
}
