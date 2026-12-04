// Where the encrypted refresh-token blob lives and how it is protected (PL-001 Requirement 28.5).
// Pure: no `fs` or `electron` import. Paths and platform are injected so it is testable anywhere.

export const SESSION_BLOB_FILE_NAME = "session.bin";
/** Owner read/write only. */
export const SESSION_FILE_MODE = 0o600;
/** Owner read/write/search only. */
export const SESSION_DIR_MODE = 0o700;

interface PathLike {
  readonly join: (...parts: string[]) => string;
  readonly relative: (from: string, to: string) => string;
  readonly isAbsolute: (path: string) => boolean;
  readonly dirname: (path: string) => string;
  readonly sep: string;
}

/** The blob path is always `<userData>/session.bin`. `userDataDir` must be Electron's `userData`. */
export function resolveSessionBlobPath(
  userDataDir: string,
  path: Pick<PathLike, "join" | "isAbsolute">,
): string {
  if (userDataDir.length === 0 || !path.isAbsolute(userDataDir)) {
    throw new Error("SESSION_STORAGE_INVALID_USER_DATA_DIR");
  }
  return path.join(userDataDir, SESSION_BLOB_FILE_NAME);
}

/** True when `blobPath` is directly inside `userDataDir` (no traversal, no nesting elsewhere). */
export function isInsideUserData(
  userDataDir: string,
  blobPath: string,
  path: PathLike,
): boolean {
  const rel = path.relative(userDataDir, blobPath);
  return rel === SESSION_BLOB_FILE_NAME && path.dirname(blobPath) !== blobPath;
}

/**
 * POSIX mode bits are only meaningful off Windows. On Windows, Node ignores them except the
 * read-only flag, and access is governed by the ACL inherited from the per-user profile directory.
 */
export function modeBitsEnforceable(platform: string): boolean {
  return platform !== "win32";
}

export type SessionStorageIssue =
  "FILE_MODE_TOO_OPEN" | "DIRECTORY_MODE_TOO_OPEN" | "PATH_OUTSIDE_USER_DATA";

export interface SessionStorageCheckInput {
  readonly platform: string;
  readonly userDataDir: string;
  readonly blobPath: string;
  /** `stat.mode` of the blob, when it exists. */
  readonly fileMode?: number;
  /** `stat.mode` of the userData directory. */
  readonly directoryMode?: number;
  readonly path: PathLike;
}

export interface SessionStorageCheck {
  readonly ok: boolean;
  /** False on Windows, where mode bits cannot be verified and the profile ACL applies. */
  readonly modeChecked: boolean;
  readonly issues: readonly SessionStorageIssue[];
}

/** Any group or other permission bit makes the entry too open. */
function tooOpen(mode: number): boolean {
  return (mode & 0o077) !== 0;
}

export function checkSessionStorage(
  input: SessionStorageCheckInput,
): SessionStorageCheck {
  const issues: SessionStorageIssue[] = [];
  if (!isInsideUserData(input.userDataDir, input.blobPath, input.path)) {
    issues.push("PATH_OUTSIDE_USER_DATA");
  }
  const modeChecked = modeBitsEnforceable(input.platform);
  if (modeChecked) {
    if (input.fileMode !== undefined && tooOpen(input.fileMode))
      issues.push("FILE_MODE_TOO_OPEN");
    if (input.directoryMode !== undefined && tooOpen(input.directoryMode)) {
      issues.push("DIRECTORY_MODE_TOO_OPEN");
    }
  }
  return { ok: issues.length === 0, modeChecked, issues };
}
