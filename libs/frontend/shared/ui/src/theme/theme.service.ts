import {
  computed,
  DestroyRef,
  inject,
  Injectable,
  InjectionToken,
  signal,
} from "@angular/core";
import { DOCUMENT } from "@angular/common";

/** User choice. `system` follows `prefers-color-scheme`. */
export type ThemeMode = "light" | "dark" | "system";
/** The theme actually applied to the document. */
export type ResolvedTheme = "light" | "dark";

/** Allowlisted preference key the app maps to the Platform_Layer preferences port. */
export const THEME_PREFERENCE_KEY = "theme";

/**
 * Persistence seam for the theme override.
 *
 * `shared/ui` may not import `core/platform` (design.md Library Catalogue), so the app wires this
 * token to the PREFERENCES port, for example:
 *   { provide: THEME_STORAGE, useFactory: () => { const p = inject(PREFERENCES);
 *     return { read: async () => { const r = await p.get("theme"); return r.status === "ok" ? r.value : null; },
 *              write: async (v) => { await p.set("theme", v); },
 *              clear: async () => { await p.remove("theme"); } }; } }
 * Only `light` or `dark` is ever written. `system` clears the override.
 */
export interface ThemeStorage {
  read(): Promise<string | null>;
  write(value: ResolvedTheme): Promise<void>;
  clear(): Promise<void>;
}

/** Default storage keeps nothing, so the library works before the app wires persistence. */
export const THEME_STORAGE = new InjectionToken<ThemeStorage>("THEME_STORAGE", {
  providedIn: "root",
  factory: () => ({
    read: () => Promise.resolve(null),
    write: () => Promise.resolve(),
    clear: () => Promise.resolve(),
  }),
});

const DARK_QUERY = "(prefers-color-scheme: dark)";

function isOverride(value: unknown): value is ResolvedTheme {
  return value === "light" || value === "dark";
}

/**
 * Light/dark theme selection (Requirement 9.2). Sets `data-theme="light|dark"` on the document
 * root; tokens/theme.css reads it. Call `init()` once at app start to load the persisted override.
 */
// @no-session-data: device theme preference, not tied to a user
@Injectable({ providedIn: "root" })
export class ThemeService {
  private readonly doc = inject(DOCUMENT);
  private readonly storage = inject(THEME_STORAGE);
  private readonly query: MediaQueryList | null;

  private readonly modeSignal = signal<ThemeMode>("system");
  private readonly systemDark = signal(false);

  readonly mode = this.modeSignal.asReadonly();
  readonly resolved = computed<ResolvedTheme>(() => {
    const mode = this.modeSignal();
    if (mode === "system") return this.systemDark() ? "dark" : "light";
    return mode;
  });

  constructor() {
    const win = this.doc.defaultView;
    this.query =
      win && typeof win.matchMedia === "function"
        ? win.matchMedia(DARK_QUERY)
        : null;
    if (this.query) {
      this.systemDark.set(this.query.matches);
      const onChange = (event: MediaQueryListEvent): void => {
        this.systemDark.set(event.matches);
        this.apply();
      };
      this.query.addEventListener("change", onChange);
      inject(DestroyRef).onDestroy(() =>
        this.query?.removeEventListener("change", onChange),
      );
    }
    this.apply();
  }

  /** Loads the persisted override. A missing, invalid or failing store leaves `system`. */
  async init(): Promise<void> {
    let stored: string | null = null;
    try {
      stored = await this.storage.read();
    } catch {
      stored = null;
    }
    this.modeSignal.set(isOverride(stored) ? stored : "system");
    this.apply();
  }

  /** Applies the mode immediately, then persists it. Storage failure does not undo the change. */
  async setMode(mode: ThemeMode): Promise<void> {
    this.modeSignal.set(mode);
    this.apply();
    try {
      if (mode === "system") await this.storage.clear();
      else await this.storage.write(mode);
    } catch {
      // Persistence is best effort; the in-memory choice stays in effect.
    }
  }

  private apply(): void {
    this.doc.documentElement.setAttribute("data-theme", this.resolved());
  }
}
