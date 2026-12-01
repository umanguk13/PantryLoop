import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  TestAuthProvider,
  correlationIdMiddleware,
  createLogger,
  errorHandler,
} from "@pantryloop/backend-common";
import express from "express";
import { createManageContacts } from "../../src/modules/organization/application/manage-contacts.ts";
import { createManageLocations } from "../../src/modules/organization/application/manage-locations.ts";
import { createManageStorefrontDesignation } from "../../src/modules/organization/application/manage-storefront-designation.ts";
import { createReadOrganization } from "../../src/modules/organization/application/read-organization.ts";
import { createRegisterOrganization } from "../../src/modules/organization/application/register-organization.ts";
import { createUpdateProfile } from "../../src/modules/organization/application/update-profile.ts";
import type { OrganizationPolicyConfig } from "../../src/modules/organization/infrastructure/policy/policy-config.ts";
import { createDenialAuditRecorder } from "../../src/modules/organization/presentation/middleware/denial-audit.ts";
import { createContactsRouter } from "../../src/modules/organization/presentation/routes/contacts.router.ts";
import { createLocationsRouter } from "../../src/modules/organization/presentation/routes/locations.router.ts";
import { createOrganizationsRouter } from "../../src/modules/organization/presentation/routes/organizations.router.ts";
import type { Harness } from "../integration/harness.ts";

// Shared setup for the consolidated PL-003 task 7.5 suites: the registration, profile, contact and
// location routers mounted together on the real unit of work (local PostGIS container).

export type Json = Record<string, unknown>;

export interface AcceptanceApp {
  readonly provider: TestAuthProvider;
  readonly base: string;
  readonly server: Server;
  setPolicy(policy: OrganizationPolicyConfig): void;
  call(
    user: string,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ status: number; json: Json; cache: string | null }>;
}

export async function startAcceptanceApp(h: Harness): Promise<AcceptanceApp> {
  const provider = await TestAuthProvider.create();
  let policy: OrganizationPolicyConfig = {};
  const auth = {
    authProvider: provider,
    accounts: { findForInternal: () => Promise.resolve(null) },
  };
  const memberships = {
    findActiveMembership: async (organizationId: string, userId: string) => {
      const m = await h.prisma.membership.findFirst({
        where: { organizationId, userId, status: "ACTIVE" },
        select: { role: true, organization: { select: { status: true } } },
      });
      return m === null
        ? null
        : { role: m.role, organizationStatus: m.organization.status };
    },
  };
  const denialAudit = createDenialAuditRecorder(h.uow);
  const app = express();
  app.use(correlationIdMiddleware());
  app.use(
    createOrganizationsRouter({
      auth,
      registerOrganization: createRegisterOrganization({ uow: h.uow }),
      readOrganization: createReadOrganization({ uow: h.uow }),
      updateProfile: createUpdateProfile({ uow: h.uow }),
      tenant: { denialAudit, memberships },
    }),
  );
  app.use(
    createContactsRouter({
      auth,
      memberships,
      denialAudit,
      manageContacts: createManageContacts({ uow: h.uow }),
    }),
  );
  app.use(
    createLocationsRouter({
      auth,
      memberships,
      denialAudit,
      manageLocations: createManageLocations({
        uow: h.uow,
        policy: () => policy,
      }),
      manageStorefront: createManageStorefrontDesignation({
        uow: h.uow,
        policy: () => policy,
      }),
    }),
  );
  app.use(errorHandler(createLogger({ service: "test", level: "silent" })));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    provider,
    base,
    server,
    setPolicy: (p) => {
      policy = p;
    },
    async call(user, method, path, body) {
      const token = await provider.issueToken({ sub: user });
      const response = await fetch(`${base}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          "x-correlation-id": `corr-${h.tag}`,
          ...(method === "POST" && path === "/api/v1/organizations"
            ? { "idempotency-key": `${h.tag}-${Math.random()}` }
            : {}),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return {
        status: response.status,
        json: (await response.json()) as Json,
        cache: response.headers.get("cache-control"),
      };
    },
  };
}

/** Every object key that appears anywhere in a JSON value. */
export function allKeys(value: unknown, into = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const v of value) allKeys(v, into);
  } else if (value !== null && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      into.add(k);
      allKeys(v, into);
    }
  }
  return into;
}
