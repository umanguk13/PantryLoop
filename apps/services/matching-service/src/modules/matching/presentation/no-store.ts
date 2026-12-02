import type { Response } from "express";

/**
 * Marks a response as uncacheable. Use on the internal `eligibility/evaluate`
 * response (SEC-008), which echoes caller-supplied snapshot data.
 * Returns the same response for chaining.
 */
export function setNoStore(res: Response): Response {
  res.setHeader("Cache-Control", "no-store");
  return res;
}
