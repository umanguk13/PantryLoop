import type { Response } from "express";

/**
 * Marks a response as uncacheable (PRV-004). Use for every response that carries a free-text reason, a
 * No_Show_Record or an appeal statement. Returns the same response for chaining.
 */
export function setNoStore(res: Response): Response {
  res.setHeader("Cache-Control", "no-store");
  return res;
}
