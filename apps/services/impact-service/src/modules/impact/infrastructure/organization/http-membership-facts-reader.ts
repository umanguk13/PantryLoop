// Membership facts over the Organization Service internal snapshot (task 7.1).
// Supplies only the facts resolveRoleScope needs; never trusts a client-supplied
// organization id (SEC-002, FR-050). Fails closed as UPSTREAM_UNAVAILABLE.
import { AppError, ServiceIdentitySigner } from "@pantryloop/backend-common";
import { z } from "zod";
import type { MembershipSnapshotFacts } from "../../domain/role-scope.ts";

const snapshotSchema = z.object({
  accountStatus: z.enum(["ACTIVE", "DISABLED"]),
  memberships: z.array(
    z.object({
      organizationId: z.string().min(1),
      role: z.string().optional(),
    }),
  ),
  platformRoles: z.array(z.string()).optional(),
});

export interface MembershipFactsReader {
  getMembershipFacts(userId: string): Promise<MembershipSnapshotFacts>;
}

export class HttpMembershipFactsReader implements MembershipFactsReader {
  private readonly baseUrl: string;
  private readonly signer: ServiceIdentitySigner;
  private readonly tokenTtlSeconds: number;

  constructor(options: {
    readonly baseUrl: string;
    readonly privateKeyPem: string;
    readonly tokenTtlSeconds: number;
  }) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.signer = new ServiceIdentitySigner({
      privateKeyPem: options.privateKeyPem,
    });
    this.tokenTtlSeconds = options.tokenTtlSeconds;
  }

  async getMembershipFacts(userId: string): Promise<MembershipSnapshotFacts> {
    try {
      const token = await this.signer.sign(
        {
          caller: "impact-service",
          audience: "organization-service",
          scopes: ["organization:read-membership"],
        },
        this.tokenTtlSeconds,
      );
      const response = await fetch(
        `${this.baseUrl}/internal/v1/users/${encodeURIComponent(userId)}/membership-snapshot`,
        {
          headers: {
            authorization: `Bearer ${token}`,
            accept: "application/json",
          },
          redirect: "error",
          signal: AbortSignal.timeout(3000),
        },
      );
      if (!response.ok) throw new Error("Membership snapshot request failed.");
      const snapshot = snapshotSchema.parse(await response.json());
      return {
        accountStatus: snapshot.accountStatus,
        isPlatformAdmin:
          snapshot.platformRoles?.includes("PLATFORM_ADMIN") ?? false,
        memberships: snapshot.memberships.map((membership) => ({
          organizationId: membership.organizationId,
          ...(membership.role !== undefined && { role: membership.role }),
        })),
      };
    } catch {
      throw new AppError(
        503,
        "UPSTREAM_UNAVAILABLE",
        "A required service is temporarily unavailable.",
      );
    }
  }
}
