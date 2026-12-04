import fc from "fast-check";
import { posix, win32 } from "node:path";
import { describe, expect, it } from "vitest";
import {
  SESSION_DIR_MODE,
  SESSION_FILE_MODE,
  checkSessionStorage,
  modeBitsEnforceable,
  resolveSessionBlobPath,
} from "./session-storage-location.ts";

describe("session storage location (Requirement 28.5)", () => {
  it("places the blob directly in the user-data directory", () => {
    expect(resolveSessionBlobPath("/home/u/.config/PantryLoop", posix)).toBe(
      "/home/u/.config/PantryLoop/session.bin",
    );
    expect(
      resolveSessionBlobPath(
        "C:\\Users\\u\\AppData\\Roaming\\PantryLoop",
        win32,
      ),
    ).toBe("C:\\Users\\u\\AppData\\Roaming\\PantryLoop\\session.bin");
  });

  it("rejects an empty or relative user-data directory", () => {
    expect(() => resolveSessionBlobPath("", posix)).toThrow();
    expect(() => resolveSessionBlobPath("relative/dir", posix)).toThrow();
  });

  it("uses owner-only modes", () => {
    expect(SESSION_FILE_MODE).toBe(0o600);
    expect(SESSION_DIR_MODE).toBe(0o700);
  });

  const base = { userDataDir: "/d", blobPath: "/d/session.bin", path: posix };

  it("accepts 0o600 file and 0o700 directory on POSIX", () => {
    const r = checkSessionStorage({
      ...base,
      platform: "linux",
      fileMode: 0o100600,
      directoryMode: 0o40700,
    });
    expect(r).toEqual({ ok: true, modeChecked: true, issues: [] });
  });

  it("flags group or world access on POSIX", () => {
    const r = checkSessionStorage({
      ...base,
      platform: "darwin",
      fileMode: 0o100644,
      directoryMode: 0o40755,
    });
    expect(r.ok).toBe(false);
    expect(r.issues).toEqual(["FILE_MODE_TOO_OPEN", "DIRECTORY_MODE_TOO_OPEN"]);
  });

  it("does not judge mode bits on Windows", () => {
    const r = checkSessionStorage({
      userDataDir: "C:\\d",
      blobPath: "C:\\d\\session.bin",
      path: win32,
      platform: "win32",
      fileMode: 0o100666,
      directoryMode: 0o40777,
    });
    expect(r).toEqual({ ok: true, modeChecked: false, issues: [] });
    expect(modeBitsEnforceable("win32")).toBe(false);
  });

  it("flags a blob outside the user-data directory on every platform", () => {
    for (const blobPath of [
      "/other/session.bin",
      "/d/sub/session.bin",
      "/d/../x/session.bin",
    ]) {
      const r = checkSessionStorage({ ...base, blobPath, platform: "linux" });
      expect(r.issues).toContain("PATH_OUTSIDE_USER_DATA");
    }
  });

  it("property: POSIX is ok exactly when no group/other bit is set", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 0o777 }),
        fc.integer({ min: 0, max: 0o777 }),
        (f, d) => {
          const r = checkSessionStorage({
            ...base,
            platform: "linux",
            fileMode: f,
            directoryMode: d,
          });
          expect(r.ok).toBe((f & 0o077) === 0 && (d & 0o077) === 0);
        },
      ),
    );
  });
});
