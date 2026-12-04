// Task 14.1: shared privacy assertion (NFR-004, PRV-001) used by every test that
// inspects a response, Audit_Event, emitted payload or log line of this service.
import assert from "node:assert/strict";
import { findPrivateData } from "@pantryloop/contracts";

export function assertNoPrivateData(value: unknown, context?: string): void {
  assert.deepEqual(findPrivateData(value), [], context);
}
