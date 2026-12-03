import { createApplication } from "@angular/platform-browser";
import {
  API_CLIENT,
  ApiClient,
  normalizeHttpError,
  normalizeNonEnvelopeFailure,
  createSubmission,
  type PreparedRequest,
} from "@pantryloop/frontend/core/api";
import { AUTH_ADAPTER, SessionScope } from "@pantryloop/frontend/core/auth";
import { createFakeAuthAdapter } from "@pantryloop/frontend/core/auth/testing";
import type { RequestContext } from "@pantryloop/frontend/shared/models";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  OrganizationApi,
  registrationSchema,
  invitationCodeSchema,
} from "./organization-api.ts";
import { OrganizationStore } from "./organization-store.ts";
import { parseArea } from "./organization-service-areas.ts";

// All identities, organizations and invitation codes in this file are synthetic test fixtures.
const ID = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const MEMBER = "33333333-3333-4333-8333-333333333333";
const INVITATION = "44444444-4444-4444-8444-444444444444";
const context: RequestContext = {
  userId: USER,
  activeOrganizationId: ID,
  memberships: [
    {
      organizationId: ID,
      organizationType: "DONOR",
      role: "DONOR_ADMIN",
      organizationStatus: "PENDING",
    },
  ],
};
const body = {
  organizationType: "DONOR" as const,
  legalName: "Synthetic Test Charity",
  displayName: "Synthetic Charity",
  publicLabel: "",
  description: "",
};
const profile = {
  ...body,
  publicLabel: null,
  description: null,
  id: ID,
  status: "PENDING",
  aggregateVersion: 1,
  callerRole: "DONOR_ADMIN",
};
const invitation = {
  invitationId: INVITATION,
  role: "DONOR_STAFF",
  status: "PENDING",
  expiresAt: "2030-01-02T00:00:00Z",
  createdAt: "2030-01-01T00:00:00Z",
  createdByUserId: USER,
};
const destroy: (() => void)[] = [];
afterEach(() => {
  destroy.splice(0).forEach((fn) => fn());
});

async function harness(initial: RequestContext = context) {
  const auth = createFakeAuthAdapter({ restorable: initial });
  await auth.restoreSession();
  const requests: PreparedRequest[] = [];
  let override: ((r: PreparedRequest) => Promise<unknown>) | undefined;
  const client = new ApiClient({
    runtime: { apiBaseUrl: "https://synthetic.example.test" },
    platform: "web",
    context: {
      getActiveOrganizationId: () =>
        auth.currentContext?.activeOrganizationId ?? null,
      getLocale: () => "en",
    },
    tokens: auth,
    transport: async (request) => {
      requests.push(request);
      let response: unknown;
      if (override !== undefined) response = await override(request);
      else if (request.path === "/organizations")
        response =
          request.method === "GET"
            ? {
                items: [
                  {
                    id: ID,
                    organizationType: "DONOR",
                    status: "PENDING",
                    role: "DONOR_ADMIN",
                    displayName: body.displayName,
                  },
                ],
              }
            : { id: ID, status: "PENDING" };
      else if (request.path.endsWith("/profile"))
        response = {
          ...profile,
          aggregateVersion: 2,
          ...(request.body as object),
        };
      else if (request.path.endsWith("/members"))
        response = {
          members: [
            {
              membershipId: MEMBER,
              userId: USER,
              role: "DONOR_ADMIN",
              status: "ACTIVE",
              joinedAt: "2030-01-01T00:00:00Z",
            },
          ],
        };
      else if (request.path.endsWith("/invitations"))
        response =
          request.method === "GET"
            ? { invitations: [invitation] }
            : { ...invitation, code: "synthetic-invitation-code" };
      else response = profile;
      return {
        status: 200,
        body: response,
        headers: {},
        correlationId: "test-reference",
      };
    },
  });
  const app = await createApplication({
    providers: [
      { provide: API_CLIENT, useValue: client },
      { provide: AUTH_ADAPTER, useValue: auth },
      OrganizationApi,
      OrganizationStore,
    ],
  });
  destroy.push(() => app.destroy());
  return {
    api: app.injector.get(OrganizationApi),
    store: () => app.injector.get(OrganizationStore),
    auth,
    requests,
    scope: app.injector.get(SessionScope),
    setResponse(fn: typeof override) {
      override = fn;
    },
  };
}

describe("organization API contracts", () => {
  test("maps verification, review and status commands to the existing service routes", async () => {
    const h = await harness();
    const CASE = "55555555-5555-4555-8555-555555555555";
    const DOCUMENT = "66666666-6666-4666-8666-666666666666";
    const createdAt = "2030-01-01T00:00:00Z";
    h.setResponse(async (request) => {
      if (
        request.path.startsWith("/organizations/") &&
        request.path.endsWith("/verification-cases") &&
        request.method === "GET"
      ) {
        return {
          items: [
            {
              id: CASE,
              organizationId: ID,
              attemptNumber: 1,
              status: "DRAFT",
              reviewerUserId: null,
              createdAt,
              decidedAt: null,
              decisionReason: null,
            },
          ],
        };
      }
      if (
        request.path.startsWith("/organizations/") &&
        request.path.endsWith("/verification-cases") &&
        request.method === "POST"
      ) {
        return { id: CASE, attemptNumber: 1, status: "DRAFT", createdAt };
      }
      if (request.path.endsWith("/documents") && request.method === "POST") {
        return {
          id: DOCUMENT,
          verificationCaseId: CASE,
          documentType: "REGISTRATION",
          contentType: "application/pdf",
          sizeBytes: 12,
          createdAt,
        };
      }
      if (request.path.endsWith("/access")) {
        return { url: "https://documents.example.test/signed", expiresInSeconds: 60 };
      }
      if (request.path.endsWith("/submit")) {
        return {
          caseId: CASE,
          organizationId: ID,
          status: "SUBMITTED",
          organizationStatus: "PENDING",
          aggregateVersion: 2,
        };
      }
      if (request.path === "/verification-cases") {
        return { items: [], nextCursor: null };
      }
      if (request.path.endsWith("/reject")) {
        return {
          caseId: CASE,
          organizationId: ID,
          status: "REJECTED",
          organizationStatus: "REJECTED",
          aggregateVersion: 3,
        };
      }
      if (request.path.endsWith("/suspend")) {
        return { organizationId: ID, status: "SUSPENDED", aggregateVersion: 4 };
      }
      if (request.path.endsWith("/status-history")) {
        return { items: [] };
      }
      return null;
    });

    await expect(
      h.api.verificationCases(ID, new AbortController().signal),
    ).resolves.toHaveLength(1);
    await expect(
      h.api.openVerificationCase(ID, createSubmission(), new AbortController().signal),
    ).resolves.toMatchObject({ id: CASE, status: "DRAFT" });

    const file = new File(["synthetic"], "proof.pdf", { type: "application/pdf" });
    await expect(
      h.api.uploadVerificationDocument(
        ID,
        CASE,
        "REGISTRATION",
        file,
        createSubmission(),
        new AbortController().signal,
      ),
    ).resolves.toMatchObject({ id: DOCUMENT });
    const upload = h.requests.find((request) => request.path.endsWith("/documents"));
    expect(upload?.body).toBeInstanceOf(FormData);
    expect((upload?.body as FormData).get("documentType")).toBe("REGISTRATION");
    expect((upload?.body as FormData).get("file")).toBe(file);

    await expect(
      h.api.verificationDocumentAccess(
        ID,
        CASE,
        DOCUMENT,
        new AbortController().signal,
      ),
    ).resolves.toMatchObject({ expiresInSeconds: 60 });
    await expect(
      h.api.submitVerificationCase(
        ID,
        CASE,
        createSubmission(),
        new AbortController().signal,
      ),
    ).resolves.toMatchObject({ status: "SUBMITTED" });
    await expect(
      h.api.reviewQueue(null, new AbortController().signal),
    ).resolves.toMatchObject({ items: [], nextCursor: null });
    await expect(
      h.api.reviewAction(
        CASE,
        "reject",
        "Synthetic reason",
        createSubmission(),
        new AbortController().signal,
      ),
    ).resolves.toMatchObject({ status: "REJECTED" });
    await expect(
      h.api.manageStatus(
        ID,
        "suspend",
        "Synthetic reason",
        createSubmission(),
        new AbortController().signal,
      ),
    ).resolves.toMatchObject({ status: "SUSPENDED" });
    await expect(
      h.api.statusHistory(ID, new AbortController().signal),
    ).resolves.toEqual([]);

    expect(
      h.requests.map(({ method, path }) => `${method} ${path}`),
    ).toEqual([
      `GET /organizations/${ID}/verification-cases`,
      `POST /organizations/${ID}/verification-cases`,
      `POST /organizations/${ID}/verification-cases/${CASE}/documents`,
      `GET /organizations/${ID}/verification-cases/${CASE}/documents/${DOCUMENT}/access`,
      `POST /organizations/${ID}/verification-cases/${CASE}/submit`,
      "GET /verification-cases",
      `POST /verification-cases/${CASE}/reject`,
      `POST /organizations/${ID}/suspend`,
      `GET /organizations/${ID}/status-history`,
    ]);
  });

  test.each(["remove", "leave", "revoke"] as const)(
    "maps %s to the existing destructive-action contract",
    async (action) => {
      const h = await harness();
      h.setResponse(async () =>
        action === "revoke"
          ? { ...invitation, status: "REVOKED" }
          : { membershipId: MEMBER, userId: USER, status: "REMOVED" },
      );
      const submission = createSubmission(),
        signal = new AbortController().signal;
      if (action === "remove")
        await h.api.removeMember(ID, MEMBER, submission, signal);
      if (action === "leave") await h.api.leave(ID, submission, signal);
      if (action === "revoke")
        await h.api.revoke(ID, INVITATION, submission, signal);
      expect(h.requests[0]).toMatchObject({
        method: action === "leave" ? "POST" : "DELETE",
        path:
          action === "remove"
            ? `/organizations/${ID}/members/${MEMBER}`
            : action === "leave"
              ? `/organizations/${ID}/members/me/leave`
              : `/organizations/${ID}/invitations/${INVITATION}`,
      });
    },
  );
  test("role management sends only the role to the tenant member endpoint", async () => {
    const h = await harness();
    h.setResponse(async () => ({
      membershipId: MEMBER,
      userId: USER,
      role: "DONOR_STAFF",
      status: "ACTIVE",
      joinedAt: "2030-01-01T00:00:00Z",
    }));
    await expect(
      h.api.changeRole(
        ID,
        MEMBER,
        "DONOR_STAFF",
        createSubmission(),
        new AbortController().signal,
      ),
    ).resolves.toMatchObject({ membershipId: MEMBER, role: "DONOR_STAFF" });
    expect(h.requests[0]?.method).toBe("PATCH");
    expect(h.requests[0]?.path).toBe(`/organizations/${ID}/members/${MEMBER}`);
    expect(h.requests[0]?.body).toEqual({ role: "DONOR_STAFF" });
  });
  test("accepts an invitation with the self-service body and decodes the membership identifiers", async () => {
    const h = await harness({ userId: USER, memberships: [] });
    h.setResponse(async () => ({
      organizationId: ID,
      membershipId: MEMBER,
      role: "DONOR_STAFF",
    }));
    await expect(
      h.api.accept(
        "synthetic-invitation-code",
        createSubmission(),
        new AbortController().signal,
      ),
    ).resolves.toMatchObject({
      organizationId: ID,
      membershipId: MEMBER,
      role: "DONOR_STAFF",
    });
    expect(h.requests[0]?.body).toEqual({ code: "synthetic-invitation-code" });
    expect(h.requests[0]?.path).toBe("/organizations/invitations/accept");
  });
  test("maps profile writes to central API with version, tenant, bearer, correlation and idempotency headers", async () => {
    const h = await harness();
    const response = await h.api.update(
      ID,
      { ...body, expectedVersion: 1 },
      createSubmission(),
      new AbortController().signal,
    );
    const request = h.requests[0];
    if (request === undefined)
      throw new Error("Missing organization API request");
    expect(request.path).toBe(`/organizations/${ID}/profile`);
    expect(request.method).toBe("PATCH");
    expect(request.headers["X-Active-Organization-Id"]).toBe(ID);
    expect(Object.keys(request.headers).map((k) => k.toLowerCase())).toEqual(
      expect.arrayContaining([
        "authorization",
        "idempotency-key",
        "x-correlation-id",
      ]),
    );
    expect(request.body).toMatchObject({
      expectedVersion: 1,
      publicLabel: null,
      description: null,
    });
    expect(response.aggregateVersion).toBe(2);
  });
  test("rejects malformed success payloads, preserving the support reference", async () => {
    const h = await harness();
    h.setResponse(async () => ({
      items: [{ id: ID, role: "PLATFORM_ADMIN" }],
    }));
    await expect(
      h.api.list(new AbortController().signal),
    ).rejects.toMatchObject({
      kind: "contract",
      correlationId: "test-reference",
    });
  });
  test("invitation list drops unsolicited one-time codes and all unknown fields", async () => {
    const h = await harness();
    h.setResponse(async () => ({
      invitations: [
        {
          ...invitation,
          code: "must-not-retain",
          privateAddress: "must-not-retain",
        },
      ],
    }));
    const result = await h.api.invitations(ID, new AbortController().signal);
    expect(result).toHaveLength(1);
    expect(result[0]).not.toHaveProperty("code");
    expect(result[0]).not.toHaveProperty("privateAddress");
  });
});

describe("organization workspace", () => {
  test("preserves the successful list when the active profile is genuinely not found", async () => {
    const h = await harness();
    vi.spyOn(h.api, "read").mockRejectedValue(
      normalizeHttpError({
        status: 404,
        body: {
          error: { code: "NOT_FOUND", message: "Synthetic missing profile" },
        },
        correlationIdHeader: "synthetic-missing-profile",
      }),
    );
    const store = h.store();
    await vi.waitFor(() => expect(store.loading()).toBe(false));
    await store.load();
    expect(store.organizations()).toHaveLength(1);
    expect(store.listLoaded()).toBe(true);
    expect(store.profile()).toBeNull();
    expect(store.error()).toMatchObject({
      kind: "notFound",
      correlationId: "synthetic-missing-profile",
    });
  });
  test.each(["network", "notFound", "forbidden", "internal"] as const)(
    "does not mistake a %s list failure for a successful empty response",
    async (kind) => {
      const h = await harness();
      vi.spyOn(h.api, "list").mockRejectedValue({
        ...normalizeNonEnvelopeFailure({ kind: "network" }),
        kind,
      });
      const store = h.store();
      await store.load();
      expect(store.listLoaded()).toBe(false);
      expect(store.error()?.kind).toBe(kind);
    },
  );
  test("a successful membership-free empty list is not an error", async () => {
    const h = await harness({ userId: USER, memberships: [] });
    vi.spyOn(h.api, "list").mockResolvedValue([]);
    const store = h.store();
    await store.load();
    expect(store.listLoaded()).toBe(true);
    expect(store.organizations()).toEqual([]);
    expect(store.error()).toBeNull();
  });
  test("a genuinely empty list does not probe a stale active organization", async () => {
    const h = await harness();
    vi.spyOn(h.api, "list").mockResolvedValue([]);
    const read = vi.spyOn(h.api, "read");
    const store = h.store();
    await store.load();
    expect(store.listLoaded()).toBe(true);
    expect(store.error()).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });
  test("late organization activation failures and reload attempts do not repopulate a logged-out workspace", async () => {
    const h = await harness();
    const store = h.store();
    await vi.waitFor(() => expect(store.profile()).not.toBeNull());
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.spyOn(h.auth, "switchOrganization").mockImplementation(async () => {
      await held;
      return { ok: false, code: "NO_SESSION" };
    });
    const activation = store.activate(ID);
    await h.auth.logout();
    await h.scope.clearAll("sessionEnded");
    const calls = h.requests.length;
    await store.load();
    expect(h.requests).toHaveLength(calls);
    release();
    await activation;
    expect(store.error()).toBeNull();
    expect(store.profile()).toBeNull();
  });
  test("rejects incompatible role choices locally and displays backend last-admin protection", async () => {
    const h = await harness();
    const store = h.store();
    await vi.waitFor(() => expect(store.profile()).not.toBeNull());
    const change = vi.spyOn(h.api, "changeRole").mockRejectedValue(
      normalizeHttpError({
        status: 409,
        correlationIdHeader: "last-admin-reference",
        body: {
          error: {
            code: "LAST_ADMIN_PROTECTED",
            message: "Synthetic last administrator",
          },
        },
      }),
    );
    expect(await store.changeRole(MEMBER, "PLATFORM_ADMIN")).toBe(false);
    expect(change).not.toHaveBeenCalled();
    expect(await store.changeRole(MEMBER, "DONOR_STAFF")).toBe(false);
    expect(store.error()).toMatchObject({
      code: "LAST_ADMIN_PROTECTED",
      correlationId: "last-admin-reference",
    });
    expect(store.notice()).toBe(false);
  });
  test("a failed late membership reload cannot repopulate errors after session clearing", async () => {
    const h = await harness();
    const store = h.store();
    await vi.waitFor(() => expect(store.profile()).not.toBeNull());
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const reload = vi
      .spyOn(h.auth, "reloadContext")
      .mockImplementation(async () => {
        await held;
        return { ok: false, code: "NO_SESSION" };
      });
    const register = store.register(body);
    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
    await h.scope.clearAll("sessionEnded");
    release();
    expect(await register).toBe(false);
    expect(store.error()).toBeNull();
    expect(store.organizations()).toEqual([]);
  });
  test("loads the current tenant, and registration refreshes authoritative memberships", async () => {
    const h = await harness();
    const store = h.store();
    await vi.waitFor(() => expect(store.profile()?.id).toBe(ID));
    expect(store.canEdit()).toBe(true);
    expect(await store.register(body)).toBe(true);
    expect(h.auth.calls).toContain("reloadContext");
  });
  test("prevents duplicate submissions and retains the registration key for an uncertain failure retry", async () => {
    const h = await harness();
    const store = h.store();
    await vi.waitFor(() => expect(store.profile()).not.toBeNull());
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    h.setResponse(async (request) => {
      if (request.method === "POST") {
        await held;
        throw normalizeNonEnvelopeFailure({ kind: "network" });
      }
      return { items: [] };
    });
    const first = store.register(body);
    expect(await store.register(body)).toBe(false);
    release();
    expect(await first).toBe(false);
    expect(store.error()?.kind).toBe("network");
    await store.register(body);
    const posts = h.requests.filter((r) => r.method === "POST");
    expect(posts).toHaveLength(2);
    expect(posts[0]?.headers["Idempotency-Key"]).toBeTruthy();
    expect(posts[0]?.headers["Idempotency-Key"]).toBe(
      posts[1]?.headers["Idempotency-Key"],
    );
  });
  test("clears one-time codes and ignores late replies after tenant/session clearing", async () => {
    const h = await harness();
    const store = h.store();
    await vi.waitFor(() => expect(store.profile()).not.toBeNull());
    expect(await store.invite("DONOR_STAFF")).toBe(true);
    expect(store.invitationCode()).toBe("synthetic-invitation-code");
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    h.setResponse(async () => {
      await held;
      return { items: [] };
    });
    const read = store.load();
    await h.scope.clearAll("organizationChanged");
    expect(store.invitationCode()).toBeNull();
    expect(store.profile()).toBeNull();
    release();
    await read;
    expect(store.profile()).toBeNull();
    expect(store.organizations()).toEqual([]);
    expect(store.error()).toBeNull();
  });
  test.each(["DONOR_STAFF", "NGO_STAFF", "DELIVERY_OPERATOR"] as const)(
    "does not offer writes to %s",
    async (role) => {
      const organizationType =
        role === "NGO_STAFF"
          ? ("NGO" as const)
          : role === "DELIVERY_OPERATOR"
            ? ("DELIVERY_PARTNER" as const)
            : ("DONOR" as const);
      const h = await harness({
        ...context,
        memberships: [
          {
            organizationId: ID,
            organizationStatus: "PENDING",
            organizationType,
            role,
          },
        ],
      });
      h.setResponse(async (request) =>
        request.path === "/organizations"
          ? {
              items: [
                {
                  id: ID,
                  organizationType,
                  role,
                  status: "PENDING",
                  displayName: "Synthetic Charity",
                },
              ],
            }
          : request.path.endsWith("/members")
            ? { members: [] }
            : { ...profile, organizationType, callerRole: role },
      );
      const store = h.store();
      await vi.waitFor(() => expect(store.profile()).not.toBeNull());
      expect(store.canEdit()).toBe(false);
      expect(store.profile()?.legalName).toBeUndefined();
      expect(await store.update(body)).toBe(false);
      expect(await store.invite("DONOR_STAFF")).toBe(false);
      expect(h.requests.every((r) => r.method === "GET")).toBe(true);
    },
  );
  test("suspension and backend conflict remain explicit failures", async () => {
    const h = await harness();
    const store = h.store();
    await vi.waitFor(() => expect(store.profile()).not.toBeNull());
    h.setResponse(async () => {
      throw normalizeHttpError({
        status: 409,
        body: {
          error: {
            code: "VERSION_CONFLICT",
            message: "Synthetic conflict",
            correlationId: "conflict-ref",
          },
        },
        correlationIdHeader: "conflict-ref",
      });
    });
    expect(await store.update(body)).toBe(false);
    expect(store.notice()).toBe(false);
    expect(store.error()).toMatchObject({
      code: "VERSION_CONFLICT",
      correlationId: "conflict-ref",
    });
    store.profile.set({
      ...profile,
      organizationType: "DONOR",
      callerRole: "DONOR_ADMIN",
      status: "SUSPENDED",
    });
    expect(store.canEdit()).toBe(false);
  });
});

describe("registration validation", () => {
  test("service-area input rejects blanks, out-of-range points and incomplete polygons without inventing policy limits", () => {
    expect(parseArea("RADIUS", "", "", "500", "").success).toBe(false);
    expect(parseArea("RADIUS", "91", "72", "500", "").success).toBe(false);
    expect(parseArea("RADIUS", "23", "72", "-1", "").success).toBe(false);
    expect(parseArea("RADIUS", "23", "72", "500", "").success).toBe(true);
    expect(parseArea("POLYGON", "", "", "", "23,72\n24,72").success).toBe(
      false,
    );
    expect(
      parseArea("POLYGON", "", "", "", "23,72\n24,72\n24,73").success,
    ).toBe(true);
  });
  test.each([null, "", "   ", undefined])(
    "invitation blank input %j reports a translation key, never a Zod message",
    (code) => {
      const result = invitationCodeSchema.safeParse({ code });
      expect(result.success).toBe(false);
      if (!result.success)
        expect(result.error.issues[0]?.message).toBe(
          "organization.invitationRequired",
        );
    },
  );
  test("normalizes invitation input and rejects overlong values safely", () => {
    expect(invitationCodeSchema.parse({ code: "  synthetic-code  " })).toEqual({
      code: "synthetic-code",
    });
    const result = invitationCodeSchema.safeParse({ code: "x".repeat(257) });
    if (result.success) throw new Error("Overlong invitation code accepted");
    expect(result.error.issues[0]?.message).toBe("organization.invalidField");
  });
  test.each([
    { legalName: " " },
    { displayName: "x".repeat(201) },
    { publicLabel: "x".repeat(101) },
    { description: "x".repeat(2001) },
    { organizationType: "PLATFORM_ADMIN" },
  ])("rejects invalid required, bounded and enum fields: %j", (change) => {
    expect(registrationSchema.safeParse({ ...body, ...change }).success).toBe(
      false,
    );
  });
  test("trims public and private names without requiring optional profile text", () => {
    expect(
      registrationSchema.parse({
        ...body,
        legalName: "  Synthetic  ",
        displayName: "  Food  ",
      }),
    ).toMatchObject({
      legalName: "Synthetic",
      displayName: "Food",
      publicLabel: "",
      description: "",
    });
  });
});
