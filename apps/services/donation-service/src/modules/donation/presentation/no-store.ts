import type { Response } from "express";

/**
 * Marks a response as uncacheable. Use for every private shape (SEC-011).
 * Returns the same response for chaining.
 */
export function setNoStore(res: Response): Response {
  res.setHeader("Cache-Control", "no-store");
  return res;
}
