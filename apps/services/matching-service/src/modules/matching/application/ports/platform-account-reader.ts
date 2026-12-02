/**
 * Port for account status and platform roles of the calling user (SEC-002).
 * Same shape and source as donation-service's `AccountContextProvider`:
 * Organization_Service's membership snapshot
 * (`GET /internal/v1/users/{userId}/membership-snapshot`). Matching keeps no
 * platform-role data of its own. Policy management is a low-volume admin path,
 * so the implementation may call Organization live. Implementations reject
 * with the `UPSTREAM_UNAVAILABLE` AppError when the source is unavailable.
 */
export interface PlatformAccountContext {
  readonly accountStatus: "ACTIVE" | "DISABLED";
  readonly platformRoles: readonly "PLATFORM_ADMIN"[];
}

export interface PlatformAccountReader {
  getAccountContext(userId: string): Promise<PlatformAccountContext>;
}
