/**
 * Test helper (PL-002 task 21.2). `evaluateAuthorization` reads a registry access mode, not the
 * task 10.1 `RoutePolicy`. This maps the old policy shape onto the equivalent access mode so the
 * task 10.x property tests keep exercising the same cases.
 */
import type { RoutePolicy } from "../src/authorization/route-policy.ts";
import type { RouteEntry } from "../src/authorization/route-registry.ts";

export function entryOf(
  policy: Pick<RoutePolicy, "requiresAuth" | "allowedRoles">,
  suspendedMode: RouteEntry["suspendedMode"] = "BLOCK_ALL",
): Pick<RouteEntry, "access" | "suspendedMode"> {
  if (!policy.requiresAuth)
    return { access: { kind: "PUBLIC" }, suspendedMode };
  if (policy.allowedRoles === undefined) {
    return { access: { kind: "ANY_AUTHENTICATED" }, suspendedMode };
  }
  return {
    access: { kind: "ROLES", roles: policy.allowedRoles },
    suspendedMode,
  };
}
