// Response-cache suppression for the audit-history route (task 1.2, SEC-005).
import type { RequestHandler } from "express";

export function noStore(): RequestHandler {
  return (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  };
}
