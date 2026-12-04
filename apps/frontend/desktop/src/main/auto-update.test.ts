import { describe, expect, it, vi } from "vitest";
import { createDisabledAutoUpdater } from "./auto-update.ts";

describe("disabled auto-update port (Requirement 28.4)", () => {
  it("reports disabled", () => {
    const updater = createDisabledAutoUpdater();
    expect(updater.enabled).toBe(false);
    expect(updater.getStatus()).toBe("disabled");
  });

  it("returns a disabled result from checkForUpdates", async () => {
    const updater = createDisabledAutoUpdater();
    await expect(updater.checkForUpdates()).resolves.toEqual({
      status: "disabled",
      reason: "AUTO_UPDATE_DISABLED",
    });
  });

  it("makes no network request when checking", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    try {
      await createDisabledAutoUpdater().checkForUpdates();
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
