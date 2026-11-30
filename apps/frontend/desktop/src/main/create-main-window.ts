import {
  buildMainWindowOptions,
  type MainWindowOptions,
} from "./window-options.ts";

/** The subset of Electron's BrowserWindow that window creation relies on. */
export interface WindowLike {
  once(event: "ready-to-show", listener: () => void): unknown;
  show(): void;
}

export type WindowFactory<W extends WindowLike> = (
  options: MainWindowOptions,
) => W;

/**
 * Creates a Desktop_Main window with the PL-001 Requirement 26.1 security baseline.
 * The window is shown only after its first paint (`ready-to-show`).
 */
export function createMainWindow<W extends WindowLike>(
  factory: WindowFactory<W>,
  preloadPath?: string,
): W {
  const window = factory(buildMainWindowOptions(preloadPath));
  window.once("ready-to-show", () => window.show());
  return window;
}
