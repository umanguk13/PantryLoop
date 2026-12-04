import "../test-setup.ts";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { TestBed } from "@angular/core/testing";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { initAngularTestEnvironment } from "../test-setup.ts";
import {
  THEME_STORAGE,
  ThemeService,
  type ThemeStorage,
} from "./theme.service.ts";

const here = dirname(fileURLToPath(import.meta.url));

class FakeMedia {
  matches: boolean;
  private listeners: ((e: MediaQueryListEvent) => void)[] = [];
  constructor(matches: boolean) {
    this.matches = matches;
  }
  addEventListener(_: string, l: (e: MediaQueryListEvent) => void): void {
    this.listeners.push(l);
  }
  removeEventListener(_: string, l: (e: MediaQueryListEvent) => void): void {
    this.listeners = this.listeners.filter((x) => x !== l);
  }
  fire(matches: boolean): void {
    this.matches = matches;
    for (const l of this.listeners) l({ matches } as MediaQueryListEvent);
  }
}

function memoryStorage(initial: string | null = null) {
  const state = { value: initial };
  const storage: ThemeStorage = {
    read: () => Promise.resolve(state.value),
    write: (v) => {
      state.value = v;
      return Promise.resolve();
    },
    clear: () => {
      state.value = null;
      return Promise.resolve();
    },
  };
  return { state, storage };
}

function setup(systemDark: boolean, storage?: ThemeStorage) {
  const media = new FakeMedia(systemDark);
  vi.stubGlobal("matchMedia", () => media);
  window.matchMedia = (() => media) as unknown as typeof window.matchMedia;
  TestBed.resetTestingModule();
  if (storage)
    TestBed.configureTestingModule({
      providers: [{ provide: THEME_STORAGE, useValue: storage }],
    });
  return { media, service: TestBed.inject(ThemeService) };
}

const attr = (): string | null =>
  document.documentElement.getAttribute("data-theme");

describe("ThemeService (Requirement 9.2)", () => {
  beforeAll(() => initAngularTestEnvironment());
  beforeEach(() => document.documentElement.removeAttribute("data-theme"));
  afterEach(() => vi.unstubAllGlobals());

  it("follows prefers-color-scheme in system mode and reacts to changes", () => {
    const { service, media } = setup(true);
    expect(service.mode()).toBe("system");
    expect(service.resolved()).toBe("dark");
    expect(attr()).toBe("dark");
    media.fire(false);
    expect(service.resolved()).toBe("light");
    expect(attr()).toBe("light");
  });

  it("an explicit mode overrides the system preference and is persisted", async () => {
    const { storage, state } = memoryStorage();
    const { service, media } = setup(true, storage);
    await service.setMode("light");
    expect(attr()).toBe("light");
    expect(state.value).toBe("light");
    media.fire(true);
    expect(attr()).toBe("light");
    await service.setMode("dark");
    expect(state.value).toBe("dark");
  });

  it("system mode clears the persisted override", async () => {
    const { storage, state } = memoryStorage("dark");
    const { service } = setup(false, storage);
    await service.init();
    expect(attr()).toBe("dark");
    await service.setMode("system");
    expect(state.value).toBeNull();
    expect(attr()).toBe("light");
  });

  it("init restores a persisted override and ignores invalid values", async () => {
    const a = setup(false, memoryStorage("dark").storage);
    await a.service.init();
    expect(a.service.mode()).toBe("dark");
    const b = setup(false, memoryStorage("purple").storage);
    await b.service.init();
    expect(b.service.mode()).toBe("system");
  });

  it("keeps working when storage fails", async () => {
    const failing: ThemeStorage = {
      read: () => Promise.reject(new Error("x")),
      write: () => Promise.reject(new Error("x")),
      clear: () => Promise.reject(new Error("x")),
    };
    const { service } = setup(false, failing);
    await service.init();
    expect(service.mode()).toBe("system");
    await service.setMode("dark");
    expect(attr()).toBe("dark");
  });
});

describe("theme.css (Requirements 9.2, 9.3, 9.4)", () => {
  const css = readFileSync(resolve(here, "../tokens/theme.css"), "utf8");
  const forced = css.slice(css.indexOf("@media (forced-colors: active)"));

  it("defines dark theme by attribute and by prefers-color-scheme", () => {
    expect(css).toContain(':root[data-theme="dark"]');
    expect(css).toContain("@media (prefers-color-scheme: dark)");
  });

  it("adapts to forced-colors using only system colors", () => {
    expect(forced).toContain("Canvas");
    expect(forced).toContain("CanvasText");
    expect(forced).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
  });

  it("disables non-essential motion under prefers-reduced-motion", () => {
    expect(css).toContain("@media (prefers-reduced-motion: reduce)");
    expect(css).toMatch(/transition-duration:\s*0\.01ms/);
    expect(css).toMatch(/animation-duration:\s*0\.01ms/);
  });

  it("is loaded by the global stylesheet", () => {
    expect(readFileSync(resolve(here, "../styles.css"), "utf8")).toContain(
      "./tokens/theme.css",
    );
  });
});
