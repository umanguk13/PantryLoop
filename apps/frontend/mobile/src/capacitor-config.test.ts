import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import config, { RENDERER_HOSTNAME } from "../capacitor.config.ts";

const sourceText = readFileSync(
  resolve(process.cwd(), "capacitor.config.ts"),
  "utf8",
);

describe("capacitor.config.ts (Requirements 25.1, 25.3)", () => {
  it("has no server.url", () => {
    expect(config.server).toBeDefined();
    expect(config.server).not.toHaveProperty("url");
    expect(sourceText).not.toMatch(/\burl\s*:/);
  });

  it("sets an explicit, non-generic hostname", () => {
    expect(config.server?.hostname).toBe(RENDERER_HOSTNAME);
    expect(config.server?.hostname).not.toBe("localhost");
    expect(config.server?.hostname).not.toMatch(/^(127\.|0\.0\.0\.0|\[?::1)/);
  });

  it("disallows cleartext traffic", () => {
    expect(config.server?.cleartext).toBe(false);
    expect(config.android?.allowMixedContent).toBe(false);
    expect(config.server?.androidScheme).toBe("https");
  });

  it("keeps allowNavigation empty or limited to https origins", () => {
    const list = config.server?.allowNavigation ?? [];
    expect(list.every((entry) => /^https:\/\/[^*]+$/.test(entry))).toBe(true);
  });

  it("imports no Angular or frontend library code", () => {
    expect(sourceText).not.toMatch(/from\s+["'](@angular|@pantryloop)/);
  });
});
