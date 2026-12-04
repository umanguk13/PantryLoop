import { afterEach } from "vitest";
import { createWebPlatformAdapters } from "../web/index.ts";
import { runPlatformPortContract } from "./port-contract.ts";

afterEach(() => {
  localStorage.clear();
});

runPlatformPortContract("web", () => createWebPlatformAdapters());
