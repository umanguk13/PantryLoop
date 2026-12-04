// Pure Role_Target lookup (task 2.1, FR-007). No I/O.
import type { NotificationTypeDefinition } from "./notification-type-catalog.ts";
import type { PlatformRole } from "./notification-types.ts";

/** True exactly when the definition's Role_Target contains the role (FR-007). */
export function isRoleTargeted(
  def: NotificationTypeDefinition,
  role: PlatformRole,
): boolean {
  return def.roleTarget.has(role);
}
