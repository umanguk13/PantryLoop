import {
  DestroyRef,
  Injectable,
  computed,
  effect,
  inject,
  signal,
} from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import {
  createSubmission,
  normalizeNonEnvelopeFailure,
  type Submission,
} from "@pantryloop/frontend/core/api";
import {
  AUTH_ADAPTER,
  registerSessionScoped,
} from "@pantryloop/frontend/core/auth";
import { SubmitGuard } from "@pantryloop/frontend/shared/forms";
import { isApiError, type ApiError } from "@pantryloop/frontend/shared/models";
import {
  OrganizationApi,
  rolesFor,
  type OrganizationInvitation,
  type OrganizationMember,
  type OrganizationProfile,
  type OrganizationSummary,
  type Registration,
} from "./organization-api.ts";

// @holds-session-data: aborts requests, invalidates late results and clears all tenant state
@Injectable()
export class OrganizationStore {
  private readonly api = inject(OrganizationApi);
  private readonly auth = inject(AUTH_ADAPTER);
  readonly context = toSignal(this.auth.context, { initialValue: null });
  readonly organizations = signal<readonly OrganizationSummary[]>([]);
  readonly profile = signal<OrganizationProfile | null>(null);
  readonly members = signal<readonly OrganizationMember[]>([]);
  readonly invitations = signal<readonly OrganizationInvitation[]>([]);
  readonly invitationCode = signal<string | null>(null);
  readonly error = signal<ApiError | null>(null);
  readonly notice = signal(false);
  readonly loading = signal(false);
  readonly listLoaded = signal(false);
  readonly guard = new SubmitGuard();
  readonly canEdit = computed(() => {
    const p = this.profile();
    const c = this.context();
    const role = c?.memberships.find(
      (m) => m.organizationId === c.activeOrganizationId,
    )?.role;
    return (
      p !== null &&
      p.id === c?.activeOrganizationId &&
      p.status !== "SUSPENDED" &&
      p.callerRole === role &&
      (role === "DONOR_ADMIN" ||
        role === "NGO_ADMIN" ||
        role === "DELIVERY_ADMIN")
    );
  });
  readonly roles = computed(() => {
    const p = this.profile();
    return p === null ? [] : rolesFor(p.organizationType);
  });
  private controller = new AbortController();
  private epoch = 0;
  private loadSequence = 0;
  private intent: {
    readonly payload: string;
    readonly submission: Submission;
  } | null = null;

  constructor() {
    registerSessionScoped("organization.workspace", () => this.clear());
    inject(DestroyRef).onDestroy(() => this.clear());
    effect(() => {
      const context = this.context();
      if (context !== null) void this.load();
    });
  }

  private clear(): void {
    this.epoch++;
    this.loadSequence++;
    this.controller.abort();
    this.controller = new AbortController();
    this.organizations.set([]);
    this.profile.set(null);
    this.members.set([]);
    this.invitations.set([]);
    this.invitationCode.set(null);
    this.intent = null;
    this.error.set(null);
    this.notice.set(false);
    this.loading.set(false);
    this.listLoaded.set(false);
  }

  async load(): Promise<void> {
    const context = this.context();
    if (context === null) return;
    const id = context.activeOrganizationId;
    const sequence = ++this.loadSequence;
    const epoch = this.epoch;
    const signal = this.controller.signal;
    this.loading.set(true);
    this.listLoaded.set(false);
    this.error.set(null);
    try {
      const organizations = await this.api.list(signal);
      if (sequence !== this.loadSequence || epoch !== this.epoch) return;
      this.organizations.set(organizations);
      this.listLoaded.set(true);
      const selectedId = organizations.some(
        (organization) => organization.id === id,
      )
        ? id
        : undefined;
      const profile =
        selectedId === undefined
          ? null
          : await this.api.read(selectedId, signal);
      const members =
        selectedId === undefined
          ? []
          : await this.api.members(selectedId, signal);
      const invitations =
        profile !== null && profile.callerRole.endsWith("_ADMIN")
          ? await this.api.invitations(profile.id, signal)
          : [];
      if (sequence !== this.loadSequence || epoch !== this.epoch) return;
      this.organizations.set(organizations);
      this.profile.set(profile);
      this.members.set(members);
      this.invitations.set(invitations);
    } catch (caught) {
      if (sequence === this.loadSequence && epoch === this.epoch) {
        this.profile.set(null);
        this.members.set([]);
        this.invitations.set([]);
        this.fail(caught);
      }
    } finally {
      if (sequence === this.loadSequence && epoch === this.epoch)
        this.loading.set(false);
    }
  }

  private fail(caught: unknown): void {
    this.error.set(
      isApiError(caught)
        ? caught
        : normalizeNonEnvelopeFailure({ kind: "contract" }),
    );
  }

  private async mutate<T>(
    payload: unknown,
    request: (submission: Submission, signal: AbortSignal) => Promise<T>,
    complete: (result: T) => void | Promise<void>,
  ): Promise<boolean> {
    const outcome = await this.guard.run(async () => {
      const epoch = this.epoch;
      const identity = JSON.stringify(payload);
      if (this.intent?.payload !== identity)
        this.intent = { payload: identity, submission: createSubmission() };
      const intent = this.intent;
      if (intent === null) throw new Error("Missing organization submission");
      this.error.set(null);
      this.notice.set(false);
      try {
        const result = await request(intent.submission, this.controller.signal);
        if (epoch !== this.epoch) return false;
        await complete(result);
        if (epoch !== this.epoch) return false;
        this.intent = null;
        this.notice.set(true);
        return true;
      } catch (caught) {
        if (epoch === this.epoch) this.fail(caught);
        return false;
      }
    });
    return outcome?.value ?? false;
  }

  private async reloadContext(): Promise<void> {
    const result = await this.auth.reloadContext();
    if (!result.ok) {
      throw {
        ...normalizeNonEnvelopeFailure({
          kind: result.code === "NETWORK_ERROR" ? "network" : "contract",
        }),
        code: result.code,
      };
    }
  }

  register(body: Registration): Promise<boolean> {
    return this.mutate(
      ["register", body],
      (s, signal) => this.api.register(body, s, signal),
      () => this.reloadContext(),
    );
  }

  accept(code: string): Promise<boolean> {
    return this.mutate(
      ["accept", code],
      (s, signal) => this.api.accept(code, s, signal),
      () => this.reloadContext(),
    );
  }

  update(body: Registration): Promise<boolean> {
    const profile = this.profile();
    if (!this.canEdit() || profile === null) {
      this.error.set({
        kind: "forbidden",
        code: "FORBIDDEN",
        retryable: false,
        i18nKey: "ui.errors.forbidden",
      });
      return Promise.resolve(false);
    }
    const update = {
      legalName: body.legalName,
      displayName: body.displayName,
      publicLabel: body.publicLabel,
      description: body.description,
      expectedVersion: profile.aggregateVersion,
    };
    return this.mutate(
      ["update", profile.id, update],
      (s, signal) => this.api.update(profile.id, update, s, signal),
      (result) => {
        this.profile.set(result);
      },
    );
  }

  changeRole(membershipId: string, value: string): Promise<boolean> {
    const profile = this.profile();
    const role = this.roles().find((role) => role === value);
    if (!this.canEdit() || profile === null || role === undefined) {
      this.error.set({
        kind: "forbidden",
        code: "FORBIDDEN",
        retryable: false,
        i18nKey: "ui.errors.forbidden",
      });
      return Promise.resolve(false);
    }
    return this.mutate(
      ["role", profile.id, membershipId, role],
      (s, signal) =>
        this.api.changeRole(profile.id, membershipId, role, s, signal),
      async () => {
        await this.reloadContext();
        await this.load();
      },
    );
  }

  invite(value: string): Promise<boolean> {
    const profile = this.profile();
    const role = this.roles().find((role) => role === value);
    if (!this.canEdit() || profile === null || role === undefined) {
      this.error.set({
        kind: "forbidden",
        code: "FORBIDDEN",
        retryable: false,
        i18nKey: "ui.errors.forbidden",
      });
      return Promise.resolve(false);
    }
    this.invitationCode.set(null);
    return this.mutate(
      ["invite", profile.id, role],
      (s, signal) => this.api.invite(profile.id, role, s, signal),
      (result) => {
        this.invitationCode.set(result.code);
        this.invitations.update((items) => [
          {
            invitationId: result.invitationId,
            role: result.role,
            status: result.status,
            expiresAt: result.expiresAt,
            createdAt: result.createdAt,
            createdByUserId: result.createdByUserId,
          },
          ...items,
        ]);
      },
    );
  }

  async activate(id: string): Promise<void> {
    await this.guard.run(async () => {
      const context = this.context();
      const result = await this.auth.switchOrganization(id);
      if (!result.ok && context !== null && this.context() === context)
        this.error.set({
          kind: "forbidden",
          code: result.code,
          retryable: false,
          i18nKey: "shell.organizationSwitchFailed",
        });
    });
  }

  private deny(): Promise<boolean> {
    this.error.set({
      kind: "forbidden",
      code: "FORBIDDEN",
      retryable: false,
      i18nKey: "ui.errors.forbidden",
    });
    return Promise.resolve(false);
  }

  removeMember(membershipId: string): Promise<boolean> {
    const profile = this.profile();
    if (!this.canEdit() || profile === null) return this.deny();
    return this.mutate(
      ["remove-member", profile.id, membershipId],
      (s, signal) => this.api.removeMember(profile.id, membershipId, s, signal),
      async () => {
        await this.reloadContext();
        await this.load();
      },
    );
  }

  leave(): Promise<boolean> {
    const profile = this.profile();
    if (profile === null || profile.status === "SUSPENDED") return this.deny();
    return this.mutate(
      ["leave", profile.id],
      (s, signal) => this.api.leave(profile.id, s, signal),
      async () => {
        await this.reloadContext();
        await this.load();
      },
    );
  }

  revoke(invitationId: string): Promise<boolean> {
    const profile = this.profile();
    if (!this.canEdit() || profile === null) return this.deny();
    return this.mutate(
      ["revoke", profile.id, invitationId],
      (s, signal) => this.api.revoke(profile.id, invitationId, s, signal),
      (result) => {
        this.invitationCode.set(null);
        this.invitations.update((items) =>
          items.map((item) =>
            item.invitationId === result.invitationId ? result : item,
          ),
        );
      },
    );
  }
}
