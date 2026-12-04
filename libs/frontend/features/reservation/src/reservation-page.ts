import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  effect,
  inject,
  signal,
} from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import { ActivatedRoute } from "@angular/router";
import { TranslocoPipe } from "@jsverse/transloco";
import {
  AUTH_ADAPTER,
  registerSessionScoped,
} from "@pantryloop/frontend/core/auth";
import {
  API_CLIENT,
  createSubmission,
  normalizeNonEnvelopeFailure,
  type Submission,
} from "@pantryloop/frontend/core/api";
import { SubmitGuard } from "@pantryloop/frontend/shared/forms";
import { isApiError, type ApiError } from "@pantryloop/frontend/shared/models";
import { z } from "zod";

// i18n-used: reservation.invalidDonationId, reservation.modeNGO_SELF_PICKUP, reservation.modeDELIVERY_PARTNER, reservation.statusRESERVED, reservation.statusACCEPTED, reservation.statusREJECTED, reservation.statusEXPIRED, reservation.statusCANCELLED, reservation.statusNO_SHOW
const reservationSchema = z.object({
  id: z.uuid(),
  donationId: z.uuid(),
  donorOrganizationId: z.uuid(),
  ngoOrganizationId: z.uuid(),
  fulfillmentMode: z.enum(["NGO_SELF_PICKUP", "DELIVERY_PARTNER"]),
  status: z.enum(["RESERVED", "ACCEPTED", "REJECTED", "EXPIRED", "CANCELLED", "NO_SHOW"]),
  collectionDeadline: z.iso.datetime({ offset: true }),
  version: z.number().int().positive(),
  createdAt: z.iso.datetime({ offset: true }),
});
const pageSchema = z.object({
  items: z.array(reservationSchema),
  nextCursor: z.string().nullable(),
});
const historySchema = z.object({
  items: z.array(
    z.object({
      fromStatus: z.string().nullable(),
      toStatus: z.string(),
      actor: z.string(),
      reason: z.string().nullable(),
      occurredAt: z.iso.datetime({ offset: true }),
    }),
  ),
  nextCursor: z.string().nullable(),
});
type Reservation = z.infer<typeof reservationSchema>;
type HistoryEntry = z.infer<typeof historySchema>["items"][number];

@Component({
  standalone: true,
  imports: [TranslocoPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2>{{ "reservation.title" | transloco }}</h2>
    @if (isNgo()) {
      <section>
        <h3>{{ "reservation.reserveHeading" | transloco }}</h3>
        <label for="reservation-donation-id">{{ "reservation.donationId" | transloco }}</label>
        <input #donationId id="reservation-donation-id" [value]="requestedDonationId()" (input)="requestedDonationId.set(donationId.value)" maxlength="36" />
        <label for="reservation-mode">{{ "reservation.fulfillmentMode" | transloco }}</label>
        <select #mode id="reservation-mode" [value]="fulfillmentMode()" (change)="fulfillmentMode.set(mode.value === 'DELIVERY_PARTNER' ? 'DELIVERY_PARTNER' : 'NGO_SELF_PICKUP')">
          <option value="NGO_SELF_PICKUP">{{ "reservation.selfPickup" | transloco }}</option>
          <option value="DELIVERY_PARTNER">{{ "reservation.delivery" | transloco }}</option>
        </select>
        <p>{{ "reservation.wholeDonation" | transloco }}</p>
        @if (localError()) { <p role="alert">{{ localError() | transloco }}</p> }
        @if (!confirming()) {
          <button type="button" [disabled]="guard.pending()" (click)="beginReservation()">{{ "reservation.reviewReservation" | transloco }}</button>
        } @else {
          <p role="alert">{{ "reservation.confirm" | transloco }}</p>
          <button type="button" [disabled]="guard.pending()" (click)="reserve()">{{ "reservation.confirmAction" | transloco }}</button>
          <button type="button" [disabled]="guard.pending()" (click)="confirming.set(false)">{{ "reservation.back" | transloco }}</button>
        }
      </section>
    }

    @if (error(); as currentError) {
      <div role="alert">
        <p>{{ currentError.i18nKey | transloco }} <code>{{ currentError.code }}</code></p>
        @if (currentError.correlationId) { <p>{{ "ui.state.error.supportReference" | transloco }}: {{ currentError.correlationId }}</p> }
        <button type="button" [disabled]="loading() || guard.pending()" (click)="load()">{{ "ui.state.retry" | transloco }}</button>
      </div>
    }
    @if (loading()) { <p role="status">{{ "ui.state.loading.label" | transloco }}</p> }
    @if (saved()) { <p role="status">{{ "reservation.saved" | transloco }}</p> }

    <section>
      <h3>{{ "reservation.history" | transloco }}</h3>
      <label for="reservation-status">{{ "reservation.statusFilter" | transloco }}</label>
      <select #status id="reservation-status" [value]="statusFilter()" (change)="statusFilter.set(status.value); load()">
        <option value="">{{ "reservation.allStatuses" | transloco }}</option>
        @for (value of statuses; track value) { <option [value]="value">{{ "reservation.status" + value | transloco }}</option> }
      </select>
      @for (item of items(); track item.id) {
        <article>
          <h4>{{ "reservation.status" + item.status | transloco }}</h4>
          <p>{{ "reservation.donationId" | transloco }}: {{ item.donationId }}</p>
          <p>{{ "reservation.mode" | transloco }}: {{ "reservation.mode" + item.fulfillmentMode | transloco }}</p>
          <p>{{ "reservation.deadline" | transloco }}: {{ item.collectionDeadline }}</p>
          <button type="button" [disabled]="guard.pending()" (click)="open(item)">{{ "reservation.details" | transloco }}</button>
          @if (isDonor() && item.status === "RESERVED" && item.fulfillmentMode === "NGO_SELF_PICKUP") {
            <button type="button" [disabled]="guard.pending()" (click)="donorDecision(item, true)">{{ "reservation.approvePickup" | transloco }}</button>
            <button type="button" [disabled]="guard.pending()" (click)="donorDecision(item, false)">{{ "reservation.denyPickup" | transloco }}</button>
          }
          @if (isNgo() && item.status === "RESERVED" && item.fulfillmentMode === "DELIVERY_PARTNER") {
            <button type="button" [disabled]="guard.pending()" (click)="acceptDelivery(item)">{{ "reservation.acceptDelivery" | transloco }}</button>
          }
          @if (item.status === "RESERVED" || item.status === "ACCEPTED") {
            <label [for]="'cancel-' + item.id">{{ "reservation.cancelReason" | transloco }}</label>
            <input #reason [id]="'cancel-' + item.id" maxlength="500" />
            <button type="button" [disabled]="guard.pending() || reason.value.trim().length === 0" (click)="cancel(item, reason.value)">{{ "reservation.cancel" | transloco }}</button>
          }
        </article>
      } @empty {
        @if (loaded()) { <p>{{ "reservation.empty" | transloco }}</p> }
      }
      @if (nextCursor()) {
        <button type="button" [disabled]="loading() || guard.pending()" (click)="load(nextCursor())">{{ "reservation.next" | transloco }}</button>
      }
    </section>
    @if (selected(); as current) {
      <section>
        <h3>{{ "reservation.detailTitle" | transloco }}</h3>
        <p>{{ "reservation.status" + current.status | transloco }}</p>
        <p>{{ "reservation.mode" + current.fulfillmentMode | transloco }}</p>
        <p>{{ "reservation.noAddress" | transloco }}</p>
        <h4>{{ "reservation.statusHistory" | transloco }}</h4>
        @for (entry of history(); track entry.occurredAt + entry.toStatus) {
          <p>{{ entry.fromStatus || "—" }} → {{ entry.toStatus }} · {{ entry.occurredAt }} @if (entry.reason) { — {{ entry.reason }} }</p>
        }
        @if (historyCursor()) { <button type="button" [disabled]="loading()" (click)="loadHistory(historyCursor())">{{ "reservation.next" | transloco }}</button> }
        <button type="button" (click)="selected.set(null)">{{ "ui.action.close" | transloco }}</button>
      </section>
    }
  `,
})
export class ReservationPage {
  private readonly client = inject(API_CLIENT);
  private readonly route = inject(ActivatedRoute);
  private readonly context = toSignal(inject(AUTH_ADAPTER).context, { initialValue: null });
  private controller = new AbortController();
  private sequence = 0;
  private epoch = 0;
  private intent: { key: string; submission: Submission } | null = null;
  readonly guard = new SubmitGuard();
  readonly statuses = ["RESERVED", "ACCEPTED", "REJECTED", "EXPIRED", "CANCELLED", "NO_SHOW"] as const;
  readonly items = signal<readonly Reservation[]>([]);
  readonly nextCursor = signal<string | null>(null);
  readonly loading = signal(false);
  readonly loaded = signal(false);
  readonly error = signal<ApiError | null>(null);
  readonly saved = signal(false);
  readonly selected = signal<Reservation | null>(null);
  readonly history = signal<readonly HistoryEntry[]>([]);
  readonly historyCursor = signal<string | null>(null);
  readonly statusFilter = signal("");
  readonly requestedDonationId = signal("");
  readonly fulfillmentMode = signal<"NGO_SELF_PICKUP" | "DELIVERY_PARTNER">("NGO_SELF_PICKUP");
  readonly confirming = signal(false);
  readonly localError = signal<string | null>(null);
  private orgId(): string | null {
    const context = this.context();
    return context?.memberships.find((membership) => membership.organizationId === context.activeOrganizationId)?.organizationId ?? null;
  }
  isNgo(): boolean {
    const context = this.context();
    return context?.memberships.some((membership) => membership.organizationId === context.activeOrganizationId && membership.organizationType === "NGO") ?? false;
  }
  isDonor(): boolean {
    const context = this.context();
    return context?.memberships.some((membership) => membership.organizationId === context.activeOrganizationId && membership.organizationType === "DONOR") ?? false;
  }
  constructor() {
    this.requestedDonationId.set(this.route.snapshot.queryParamMap.get("donationId") ?? "");
    registerSessionScoped("reservation.workspace", () => this.clear());
    inject(DestroyRef).onDestroy(() => this.clear());
    effect(() => {
      const activeId = this.context()?.activeOrganizationId;
      if (activeId) void this.load();
    });
  }
  async load(cursor?: string | null): Promise<void> {
    const organizationId = this.orgId();
    if (!organizationId) return;
    await this.run(async (sequence) => {
      const query: Record<string, string | number> = {
        side: this.isNgo() ? "NGO" : "DONOR",
        organizationId,
        limit: 20,
      };
      if (this.statusFilter()) query["status"] = this.statusFilter();
      if (cursor) query["cursor"] = cursor;
      const response = await this.client.get("/reservations", { query, signal: this.controller.signal });
      const parsed = pageSchema.safeParse(response.body);
      if (!parsed.success) throw normalizeNonEnvelopeFailure({ kind: "contract", status: response.status, correlationIdHeader: response.correlationId });
      if (sequence !== this.sequence) return;
      this.items.set(cursor ? [...this.items(), ...parsed.data.items] : parsed.data.items);
      this.nextCursor.set(parsed.data.nextCursor);
      this.loaded.set(true);
    });
  }
  beginReservation(): void {
    this.localError.set(null);
    if (!z.uuid().safeParse(this.requestedDonationId().trim()).success) {
      this.localError.set("reservation.invalidDonationId");
      return;
    }
    this.confirming.set(true);
  }
  async reserve(): Promise<void> {
    const organizationId = this.orgId();
    const donationId = this.requestedDonationId().trim();
    if (!organizationId || !this.isNgo() || !this.confirming() || !z.uuid().safeParse(donationId).success) return;
    await this.mutate(`reserve:${organizationId}:${donationId}:${this.fulfillmentMode()}`, async (submission, isCurrent) => {
      const response = await this.client.post("/reservations", {
        donationId,
        organizationId,
        fulfillmentMode: this.fulfillmentMode(),
      }, submission, { signal: this.controller.signal });
      if (!isCurrent()) return;
      const parsed = reservationSchema.safeParse(response.body);
      if (!parsed.success) throw normalizeNonEnvelopeFailure({ kind: "contract", status: response.status, correlationIdHeader: response.correlationId });
      this.confirming.set(false);
      this.saved.set(true);
      await this.load();
    });
  }
  async open(item: Reservation): Promise<void> {
    await this.run(async (sequence) => {
      const response = await this.client.get(`/reservations/${encodeURIComponent(item.id)}`, { signal: this.controller.signal });
      const parsed = reservationSchema.safeParse(response.body);
      if (!parsed.success) throw normalizeNonEnvelopeFailure({ kind: "contract", status: response.status, correlationIdHeader: response.correlationId });
      if (sequence !== this.sequence) return;
      this.selected.set(parsed.data);
      this.history.set([]);
      this.historyCursor.set(null);
      await this.loadHistory();
    });
  }
  async loadHistory(cursor?: string | null): Promise<void> {
    const reservation = this.selected();
    if (!reservation) return;
    await this.run(async (sequence) => {
      const response = await this.client.get(`/reservations/${encodeURIComponent(reservation.id)}/status-history`, {
        query: { limit: 20, ...(cursor ? { cursor } : {}) },
        signal: this.controller.signal,
      });
      const parsed = historySchema.safeParse(response.body);
      if (!parsed.success) throw normalizeNonEnvelopeFailure({ kind: "contract", status: response.status, correlationIdHeader: response.correlationId });
      if (sequence === this.sequence) {
        this.history.set(cursor ? [...this.history(), ...parsed.data.items] : parsed.data.items);
        this.historyCursor.set(parsed.data.nextCursor);
      }
    });
  }
  async donorDecision(item: Reservation, approved: boolean): Promise<void> {
    await this.mutate(`donor-approval:${item.id}:${approved}`, async (submission, isCurrent) => {
      await this.updateReservation(`/reservations/${encodeURIComponent(item.id)}/donor-approval`, { approved }, submission, isCurrent);
    });
  }
  async acceptDelivery(item: Reservation): Promise<void> {
    await this.mutate(`accept:${item.id}`, async (submission, isCurrent) => {
      await this.updateReservation(`/reservations/${encodeURIComponent(item.id)}/accept`, undefined, submission, isCurrent);
    });
  }
  async cancel(item: Reservation, reason: string): Promise<void> {
    const trimmed = reason.trim();
    if (!trimmed || trimmed.length > 500) return;
    await this.mutate(`cancel:${item.id}:${trimmed}`, async (submission, isCurrent) => {
      await this.updateReservation(`/reservations/${encodeURIComponent(item.id)}/cancel`, { reason: trimmed }, submission, isCurrent);
    });
  }
  private async updateReservation(path: string, body: unknown, submission: Submission, isCurrent: () => boolean): Promise<void> {
    const response = await this.client.post(path, body, submission, { signal: this.controller.signal });
    if (!isCurrent()) return;
    const parsed = reservationSchema.safeParse(response.body);
    if (!parsed.success) throw normalizeNonEnvelopeFailure({ kind: "contract", status: response.status, correlationIdHeader: response.correlationId });
    this.saved.set(true);
    await this.load();
    if (isCurrent() && this.selected()?.id === parsed.data.id) await this.open(parsed.data);
  }
  private async mutate(key: string, request: (submission: Submission, isCurrent: () => boolean) => Promise<void>): Promise<void> {
    await this.guard.run(async () => {
      const epoch = this.epoch;
      const isCurrent = () => epoch === this.epoch;
      const identity = key;
      if (this.intent?.key !== identity) this.intent = { key: identity, submission: createSubmission() };
      this.error.set(null);
      this.saved.set(false);
      try {
        await request(this.intent.submission, isCurrent);
        if (isCurrent()) this.intent = null;
      } catch (caught) {
        if (isCurrent()) this.fail(caught);
      }
    });
  }
  private async run(request: (sequence: number) => Promise<void>): Promise<void> {
    const sequence = ++this.sequence;
    this.error.set(null);
    this.loading.set(true);
    try {
      await request(sequence);
    } catch (caught) {
      if (sequence === this.sequence) this.fail(caught);
    } finally {
      if (sequence === this.sequence) this.loading.set(false);
    }
  }
  private fail(caught: unknown): void {
    this.error.set(isApiError(caught) ? caught : normalizeNonEnvelopeFailure({ kind: "contract" }));
  }
  private clear(): void {
    this.epoch++;
    this.sequence++;
    this.controller.abort();
    this.controller = new AbortController();
    this.items.set([]);
    this.nextCursor.set(null);
    this.selected.set(null);
    this.history.set([]);
    this.historyCursor.set(null);
    this.error.set(null);
    this.loading.set(false);
    this.loaded.set(false);
    this.saved.set(false);
    this.confirming.set(false);
    this.requestedDonationId.set("");
    this.statusFilter.set("");
    this.fulfillmentMode.set("NGO_SELF_PICKUP");
    this.localError.set(null);
    this.intent = null;
  }
}
