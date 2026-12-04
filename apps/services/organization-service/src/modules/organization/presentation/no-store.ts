import type { Response } from "express";

/** Marks a response as non-cacheable. Use for every private shape (SEC-012). */
export function setNoStore(res: Response): Response {
  res.setHeader("Cache-Control", "no-store");
  return res;
}
