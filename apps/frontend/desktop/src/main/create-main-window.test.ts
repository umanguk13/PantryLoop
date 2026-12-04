import { describe, expect, it } from "vitest";
import { createMainWindow, type WindowLike } from "./create-main-window.ts";
import {
  buildMainWindowOptions,
  SECURE_WEB_PREFERENCES,
  type MainWindowOptions,
} from "./window-options.ts";

class FakeWindow implements WindowLike {
  shown = false;
  private readyListener: (() => void) | undefined;
  constructor(readonly options: MainWindowOptions) {}
  once(_event: "ready-to-show", listener: () => void): void {
    this.readyListener = listener;
  }
  show(): void {
    this.shown = true;
  }
  emitReady(): void {
    this.readyListener?.();
  }
}

describe("Desktop_Main window creation (Requirement 26.1)", () => {
  it("passes exactly the mandatory security flags", () => {
    const window = createMainWindow(
      (o) => new FakeWindow(o),
      "/app/preload.js",
    );
    expect(window.options.webPreferences).toEqual({
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      nodeIntegrationInWorker: false,
      preload: "/app/preload.js",
    });
  });

  it("omits preload when none is given and keeps flags frozen", () => {
    const options = buildMainWindowOptions();
    expect("preload" in options.webPreferences).toBe(false);
    expect(Object.isFrozen(SECURE_WEB_PREFERENCES)).toBe(true);
  });

  it("shows the window only after ready-to-show", () => {
    const window = createMainWindow((o) => new FakeWindow(o));
    expect(window.shown).toBe(false);
    window.emitReady();
    expect(window.shown).toBe(true);
  });
});
