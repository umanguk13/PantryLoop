import { AppError, ServiceIdentitySigner } from "@pantryloop/backend-common";
import { z } from "zod";
import type {
  MembershipSnapshot,
  MembershipSnapshotReader,
} from "../../presentation/middleware/recipient-scope.middleware.ts";

const snapshotSchema = z.object({
  accountStatus: z.enum(["ACTIVE", "DISABLED"]),
  memberships: z.array(
    z.object({
      organizationId: z.string().min(1),
      role: z.enum([
        "DONOR_ADMIN",
        "DONOR_STAFF",
        "NGO_ADMIN",
        "NGO_STAFF",
        "DELIVERY_ADMIN",
        "DELIVERY_OPERATOR",
      ]),
    }),
  ),
});

export class HttpMembershipSnapshotReader implements MembershipSnapshotReader {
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

  async getMembershipSnapshot(userId: string): Promise<MembershipSnapshot> {
    try {
      const token = await this.signer.sign(
        {
          caller: "notification-service",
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
      return snapshotSchema.parse(await response.json());
    } catch {
      throw new AppError(
        503,
        "UPSTREAM_UNAVAILABLE",
        "A required service is temporarily unavailable.",
      );
    }
  }
}
