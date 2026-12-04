import { DestroyRef, Injectable, effect, inject, signal } from "@angular/core";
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
  DonationApi,
  type Donation,
  type DonationForm,
  type DonationReferences,
  type PickupForm,
} from "./donation-api.ts";

// @holds-session-data: abort and generation guard reject late responses; tenant/session resets clear all data
@Injectable()
export class DonationStore {
  private readonly api = inject(DonationApi);
  private readonly context = toSignal(inject(AUTH_ADAPTER).context, {
    initialValue: null,
  });
  readonly items = signal<readonly Donation[]>([]);
  readonly selected = signal<Donation | null>(null);
  readonly references = signal<DonationReferences | null>(null);
  readonly images = signal<Awaited<ReturnType<DonationApi["images"]>>>([]);
  readonly history = signal<
    Awaited<ReturnType<DonationApi["history"]>>["items"]
  >([]);
  readonly historyCursor = signal<string | null>(null);
  readonly nextCursor = signal<string | null>(null);
  readonly filter = signal("");
  readonly loaded = signal(false);
  readonly loading = signal(false);
  readonly opening = signal(false);
  readonly error = signal<ApiError | null>(null);
  readonly saved = signal(false);
  readonly guard = new SubmitGuard();
  private controller = new AbortController();
  private epoch = 0;
  private sequence = 0;
  private selection = 0;
  private intent: { key: string; submission: Submission } | null = null;
  constructor() {
    registerSessionScoped("donation.workspace", () => this.clear());
    inject(DestroyRef).onDestroy(() => this.clear());
    effect(() => {
      if (this.context()?.activeOrganizationId !== undefined) void this.load();
    });
  }
  private clear(): void {
    this.epoch++;
    this.sequence++;
    this.selection++;
    this.controller.abort();
    this.controller = new AbortController();
    this.items.set([]);
    this.selected.set(null);
    this.references.set(null);
    this.images.set([]);
    this.history.set([]);
    this.historyCursor.set(null);
    this.nextCursor.set(null);
    this.filter.set("");
    this.loaded.set(false);
    this.loading.set(false);
    this.opening.set(false);
    this.error.set(null);
    this.saved.set(false);
    this.intent = null;
  }
  private fail(error: unknown): void {
    this.error.set(
      isApiError(error)
        ? error
        : normalizeNonEnvelopeFailure({ kind: "contract" }),
    );
  }
  async load(cursor: string | null = null): Promise<void> {
    if (!this.context()?.activeOrganizationId) return;
    const epoch = this.epoch,
      sequence = ++this.sequence;
    this.loading.set(true);
    this.loaded.set(false);
    this.error.set(null);
    try {
      const page = await this.api.list(
        this.filter(),
        cursor,
        this.controller.signal,
      );
      if (epoch !== this.epoch || sequence !== this.sequence) return;
      this.items.set(page.items);
      this.nextCursor.set(page.nextCursor);
      this.loaded.set(true);
      const references = await this.api.references(this.controller.signal);
      if (epoch === this.epoch && sequence === this.sequence)
        this.references.set(references);
    } catch (error) {
      if (epoch === this.epoch && sequence === this.sequence) this.fail(error);
    } finally {
      if (epoch === this.epoch && sequence === this.sequence)
        this.loading.set(false);
    }
  }
  newDraft(): void {
    this.selection++;
    this.opening.set(false);
    this.selected.set(null);
    this.images.set([]);
    this.history.set([]);
    this.historyCursor.set(null);
    this.saved.set(false);
  }
  async open(id: string): Promise<void> {
    const epoch = this.epoch,
      selection = ++this.selection;
    this.selected.set(null);
    this.images.set([]);
    this.history.set([]);
    this.historyCursor.set(null);
    this.error.set(null);
    this.saved.set(false);
    this.opening.set(true);
    try {
      const value = await this.api.read(id, this.controller.signal);
      if (epoch !== this.epoch || selection !== this.selection) return;
      this.selected.set(value);
      const images = await this.api.images(id, this.controller.signal);
      if (epoch !== this.epoch || selection !== this.selection) return;
      this.images.set(images);
      await this.loadHistory();
    } catch (error) {
      if (epoch === this.epoch && selection === this.selection)
        this.fail(error);
    } finally {
      if (epoch === this.epoch && selection === this.selection)
        this.opening.set(false);
    }
  }
  private async mutate(
    key: unknown,
    request: (s: Submission, signal: AbortSignal) => Promise<void>,
  ): Promise<void> {
    await this.guard.run(async () => {
      const epoch = this.epoch;
      const identity = JSON.stringify(key);
      if (this.intent?.key !== identity)
        this.intent = { key: identity, submission: createSubmission() };
      this.error.set(null);
      this.saved.set(false);
      try {
        await request(this.intent.submission, this.controller.signal);
        if (epoch !== this.epoch) return;
        this.intent = null;
        this.saved.set(true);
        await this.load();
      } catch (error) {
        if (epoch === this.epoch) this.fail(error);
      }
    });
  }
  async save(form: DonationForm, declarationPolicyVersion?: string): Promise<void> {
    if (this.opening()) return;
    const current = this.selected(),
      epoch = this.epoch;
    await this.mutate(
      ["save", current?.id, current?.version, form, declarationPolicyVersion],
      async (s, signal) => {
        const result = await this.api.save(
          form,
          current,
          s,
          signal,
          declarationPolicyVersion,
        );
        if (epoch === this.epoch) this.selected.set(result);
      },
    );
  }
  async action(
    action: "publish" | "pause" | "resume" | "cancel",
    details: { declarationPolicyVersion?: string; reasonCode?: string },
  ): Promise<void> {
    const current = this.selected(),
      epoch = this.epoch;
    if (current === null) return;
    await this.mutate(
      [action, current.id, current.version, details],
      async (s, signal) => {
        const result = await this.api.action(
          current,
          action,
          details,
          s,
          signal,
        );
        if (epoch === this.epoch) this.selected.set(result);
      },
    );
  }
  async upload(file: File): Promise<void> {
    const current = this.selected(),
      epoch = this.epoch;
    if (current === null) return;
    await this.mutate(
      ["image", current.id, file.name, file.size, file.lastModified],
      async (s, signal) => {
        await this.api.upload(current.id, file, s, signal);
        const refreshed = await this.api.read(current.id, signal);
        const images = await this.api.images(current.id, signal);
        if (epoch === this.epoch) {
          this.selected.set(refreshed);
          this.images.set(images);
        }
      },
    );
  }
  async loadHistory(cursor: string | null = null): Promise<void> {
    const current = this.selected(),
      epoch = this.epoch,
      selection = this.selection;
    if (current === null) return;
    try {
      const result = await this.api.history(
        current.id,
        cursor,
        this.controller.signal,
      );
      if (epoch === this.epoch && selection === this.selection) {
        this.history.update((items) =>
          cursor === null ? result.items : [...items, ...result.items],
        );
        this.historyCursor.set(result.nextCursor);
      }
    } catch (error) {
      if (epoch === this.epoch && selection === this.selection)
        this.fail(error);
    }
  }
  async pickup(value: PickupForm): Promise<void> {
    const current = this.selected(),
      epoch = this.epoch;
    if (current === null) return;
    await this.mutate(["pickup", current.id, value], async (s, signal) => {
      await this.api.pickup(current.id, value, s, signal);
      const refreshed = await this.api.read(current.id, signal);
      if (epoch === this.epoch) this.selected.set(refreshed);
    });
  }
}
