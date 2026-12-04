import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  inject,
  signal,
} from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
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

// i18n-used: fulfillment.statusCREATED, fulfillment.statusCOLLECTOR_DESIGNATED, fulfillment.statusTASK_OPEN, fulfillment.statusTASK_ASSIGNED, fulfillment.statusOPERATOR_ACCEPTED, fulfillment.statusPICKUP_CONFIRMED, fulfillment.statusHANDED_OVER, fulfillment.statusPICKED_UP, fulfillment.statusDELIVERED, fulfillment.statusRECEIPT_CONFIRMED, fulfillment.statusCOMPLETED, fulfillment.statusCANCELLED, fulfillment.statusFAILED_PICKUP, fulfillment.statusFAILED_DELIVERY, fulfillment.purposePICKUP, fulfillment.purposeDROPOFF, fulfillment.failureStagePICKUP, fulfillment.failureStageDELIVERY, fulfillment.incidentFOOD_SAFETY_CONCERN, fulfillment.incidentQUANTITY_DISCREPANCY, fulfillment.incidentFAILED_PICKUP, fulfillment.incidentFAILED_DELIVERY, fulfillment.incidentOPERATOR_UNAVAILABLE, fulfillment.incidentUPSTREAM_CANCELLED_AFTER_CUSTODY, fulfillment.incidentOTHER, fulfillment.incidentOutcomePENDING, fulfillment.incidentOutcomeRESUME, fulfillment.incidentOutcomeTERMINATE, fulfillment.modeNGO_SELF_PICKUP, fulfillment.modeDELIVERY_PARTNER
const statusSchema = z.enum([
  "CREATED", "COLLECTOR_DESIGNATED", "TASK_OPEN", "TASK_ASSIGNED",
  "OPERATOR_ACCEPTED", "PICKUP_CONFIRMED", "HANDED_OVER", "PICKED_UP",
  "DELIVERED", "RECEIPT_CONFIRMED", "COMPLETED", "CANCELLED",
  "FAILED_PICKUP", "FAILED_DELIVERY",
]);
const quantitySchema = z.string().regex(/^\d{1,9}(\.\d{1,3})?$/);
const assignmentSchema = z.object({
  id: z.uuid(),
  partnerOrgId: z.uuid(),
  operatorUserId: z.uuid(),
  assignmentMode: z.enum(["ADMIN_ASSIGNED", "SELF_ASSIGNED"]),
}).strict();
const fulfillmentSchema = z.object({
  id: z.uuid(),
  reservationId: z.uuid(),
  donationId: z.uuid(),
  ngoOrganizationId: z.uuid(),
  donorOrganizationId: z.uuid(),
  fulfillmentMode: z.enum(["NGO_SELF_PICKUP", "DELIVERY_PARTNER"]),
  status: statusSchema,
  isHeld: z.boolean(),
  version: z.number().int().positive(),
  collectorUserId: z.uuid().nullable(),
  unitCode: z.string(),
  reservedQuantity: quantitySchema,
  handedOverQuantity: quantitySchema.nullable(),
  partnerCollectedQuantity: quantitySchema.nullable(),
  deliveredQuantity: quantitySchema.nullable(),
  recipientReceivedQuantity: quantitySchema.nullable(),
  verifiedCompletedQuantity: quantitySchema.nullable(),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
  deliveryTask: z.object({
    id: z.uuid(),
    claimedByOrgId: z.uuid().nullable(),
    assignments: z.array(assignmentSchema),
  }).strict().nullable(),
}).strict();
const pageSchema = z.object({ items: z.array(fulfillmentSchema), nextCursor: z.string().nullable() });
const historySchema = z.object({
  items: z.array(z.object({
    id: z.uuid(),
    actor: z.string(),
    fromStatus: statusSchema.nullable(),
    toStatus: statusSchema,
    reason: z.string().nullable(),
    occurredAt: z.iso.datetime({ offset: true }),
  }).strict()),
  nextCursor: z.string().nullable(),
});
const trackingSchema = z.object({
  fulfillmentId: z.uuid(),
  currentStage: statusSchema,
  isHeld: z.boolean(),
  milestones: z.array(z.object({
    id: z.uuid(),
    actor: z.string(),
    fromStatus: statusSchema.nullable(),
    toStatus: statusSchema,
    reason: z.string().nullable(),
    occurredAt: z.iso.datetime({ offset: true }),
  }).strict()),
  quantities: z.object({
    reserved: quantitySchema,
    handedOver: quantitySchema.nullable(),
    partnerCollected: quantitySchema.nullable(),
    delivered: quantitySchema.nullable(),
    recipientReceived: quantitySchema.nullable(),
    verifiedCompleted: quantitySchema.nullable(),
    unitCode: z.string(),
  }).strict(),
}).strict();
const otpSchema = z.object({
  otpId: z.uuid(),
  purpose: z.enum(["PICKUP", "DROPOFF"]),
  expiresAt: z.iso.datetime({ offset: true }),
  code: z.string().regex(/^\d{6}$/).optional(),
}).strict();
const privateLocationSchema = z.union([
  z.object({
    donationId: z.uuid(),
    exactAddress: z.string().min(1),
    exactLat: z.number().min(-90).max(90),
    exactLng: z.number().min(-180).max(180),
    pickupInstructions: z.string().nullable(),
  }).strict(),
  z.object({
    organizationId: z.uuid(),
    exactAddress: z.string().min(1),
    exactLat: z.number().min(-90).max(90),
    exactLng: z.number().min(-180).max(180),
  }).strict(),
]);
type Fulfillment = z.infer<typeof fulfillmentSchema>;
type History = z.infer<typeof historySchema>["items"][number];
type Tracking = z.infer<typeof trackingSchema>;
type IncidentType = "FOOD_SAFETY_CONCERN" | "QUANTITY_DISCREPANCY" | "FAILED_PICKUP" | "FAILED_DELIVERY" | "OPERATOR_UNAVAILABLE" | "UPSTREAM_CANCELLED_AFTER_CUSTODY" | "OTHER";

@Component({
  standalone: true,
  imports: [TranslocoPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2>{{ "fulfillment.title" | transloco }}</h2>
    <p>{{ "fulfillment.locationPrivacy" | transloco }}</p>
    @if (error(); as currentError) {
      <div role="alert">
        <p>{{ currentError.i18nKey | transloco }} <code>{{ currentError.code }}</code></p>
        @if (currentError.correlationId) { <p>{{ "ui.state.error.supportReference" | transloco }}: {{ currentError.correlationId }}</p> }
        <button type="button" [disabled]="loading() || guard.pending()" (click)="load()">{{ "ui.state.retry" | transloco }}</button>
      </div>
    }
    @if (loading()) { <p role="status">{{ "ui.state.loading.label" | transloco }}</p> }
    @if (saved()) { <p role="status">{{ "fulfillment.saved" | transloco }}</p> }
    <label for="fulfillment-status">{{ "fulfillment.statusFilter" | transloco }}</label>
    <select #status id="fulfillment-status" [value]="statusFilter()" (change)="statusFilter.set(status.value); load()">
      <option value="">{{ "fulfillment.allStatuses" | transloco }}</option>
      @for (value of statuses; track value) { <option [value]="value">{{ "fulfillment.status" + value | transloco }}</option> }
    </select>
    @for (item of items(); track item.id) {
      <article>
        <h3>{{ "fulfillment.mode" + item.fulfillmentMode | transloco }} · {{ "fulfillment.status" + item.status | transloco }}</h3>
        <p>{{ "fulfillment.reservedQuantity" | transloco }}: {{ item.reservedQuantity }} {{ item.unitCode }}</p>
        @if (item.isHeld) { <p role="alert">{{ "fulfillment.held" | transloco }}</p> }
        <button type="button" [disabled]="guard.pending()" (click)="open(item)">{{ "fulfillment.open" | transloco }}</button>
      </article>
    } @empty { @if (loaded()) { <p>{{ "fulfillment.empty" | transloco }}</p> } }
    @if (nextCursor()) { <button type="button" [disabled]="loading()" (click)="load(nextCursor())">{{ "fulfillment.next" | transloco }}</button> }

    @if (selected(); as current) {
      <section>
        <h3>{{ "fulfillment.details" | transloco }}</h3>
        <p>{{ "fulfillment.status" + current.status | transloco }} · {{ "fulfillment.mode" + current.fulfillmentMode | transloco }}</p>
        <p>{{ "fulfillment.reservedQuantity" | transloco }}: {{ current.reservedQuantity }} {{ current.unitCode }}</p>
        @if (current.isHeld) { <p role="alert">{{ "fulfillment.held" | transloco }}</p> }
        <button type="button" [disabled]="loading()" (click)="loadTracking()">{{ "fulfillment.tracking" | transloco }}</button>
        <button type="button" [disabled]="loading()" (click)="loadHistory()">{{ "fulfillment.history" | transloco }}</button>
        @if (current.fulfillmentMode === "NGO_SELF_PICKUP" && isNgo()) {
          <label for="fulfillment-collector">{{ "fulfillment.collectorUserId" | transloco }}</label>
          <input #collector id="fulfillment-collector" maxlength="36" />
          <button type="button" [disabled]="guard.pending() || !collector.value" (click)="designateCollector(current, collector.value)">{{ "fulfillment.designateCollector" | transloco }}</button>
        }
        <label for="fulfillment-policy">{{ "fulfillment.policyVersion" | transloco }}</label>
        <input #policy id="fulfillment-policy" maxlength="64" />
        @if (isDonor()) {
          <button type="button" [disabled]="guard.pending() || !policy.value" (click)="consent(current, 'DONOR_PICKUP_CONSENT', policy.value)">{{ "fulfillment.donorConsent" | transloco }}</button>
        }
        @if (isNgo()) {
          <button type="button" [disabled]="guard.pending() || !policy.value" (click)="consent(current, 'NGO_DROPOFF_CONSENT', policy.value)">{{ "fulfillment.ngoConsent" | transloco }}</button>
        }
        <label for="fulfillment-purpose">{{ "fulfillment.otpPurpose" | transloco }}</label>
        <select #purpose id="fulfillment-purpose" [value]="otpPurpose()" (change)="otpPurpose.set(purpose.value === 'DROPOFF' ? 'DROPOFF' : 'PICKUP')">
          <option value="PICKUP">{{ "fulfillment.purposePICKUP" | transloco }}</option><option value="DROPOFF">{{ "fulfillment.purposeDROPOFF" | transloco }}</option>
        </select>
        <button type="button" [disabled]="guard.pending()" (click)="issueOtp(current)">{{ "fulfillment.issueOtp" | transloco }}</button>
        @if (issuedOtp(); as issued) {
          <p role="status">{{ "fulfillment.otpExpires" | transloco }}: {{ issued.expiresAt }}</p>
          @if (issued.code) { <p><strong>{{ issued.code }}</strong></p> } @else { <p>{{ "fulfillment.otpReplay" | transloco }}</p> }
        }
        <label for="fulfillment-code">{{ "fulfillment.otpCode" | transloco }}</label>
        <input #code id="fulfillment-code" maxlength="64" autocomplete="one-time-code" />
        <button type="button" [disabled]="guard.pending() || !code.value" (click)="confirmPickup(current, code.value)">{{ "fulfillment.verifyPickupOtp" | transloco }}</button>
        <label for="fulfillment-quantity">{{ "fulfillment.quantity" | transloco }}</label>
        <input #quantity id="fulfillment-quantity" inputmode="decimal" maxlength="13" />
        <label for="fulfillment-reason">{{ "fulfillment.reason" | transloco }}</label>
        <textarea #reason id="fulfillment-reason" maxlength="2000"></textarea>
        <button type="button" [disabled]="guard.pending() || !quantity.value" (click)="quantityAction(current, 'handover', quantity.value, reason.value)">{{ "fulfillment.handover" | transloco }}</button>
        <button type="button" [disabled]="guard.pending() || !quantity.value" (click)="quantityAction(current, 'receipt', quantity.value, reason.value)">{{ "fulfillment.receipt" | transloco }}</button>
        <button type="button" [disabled]="guard.pending() || !quantity.value || !reason.value.trim()" (click)="quantityAction(current, 'quantity-correction', quantity.value, reason.value)">{{ "fulfillment.correctQuantity" | transloco }}</button>
        <label for="fulfillment-failure-stage">{{ "fulfillment.failureStage" | transloco }}</label>
        <select #failureStage id="fulfillment-failure-stage" [value]="failureStageValue()" (change)="failureStageValue.set(failureStage.value === 'DELIVERY' ? 'DELIVERY' : 'PICKUP')">
          <option value="PICKUP">{{ "fulfillment.failureStagePICKUP" | transloco }}</option><option value="DELIVERY">{{ "fulfillment.failureStageDELIVERY" | transloco }}</option>
        </select>
        <button type="button" [disabled]="guard.pending() || !reason.value.trim()" (click)="reportFailure(current, failureStage.value, reason.value)">{{ "fulfillment.reportFailure" | transloco }}</button>
        <label for="fulfillment-incident-type">{{ "fulfillment.incidentType" | transloco }}</label>
        <select #incidentTypeSelect id="fulfillment-incident-type" [value]="incidentType()">
          @for (value of incidentTypes; track value) { <option [value]="value">{{ "fulfillment.incident" + value | transloco }}</option> }
        </select>
        <button type="button" [disabled]="guard.pending() || !reason.value.trim()" (click)="reportIncident(current, incidentTypeSelect.value, reason.value)">{{ "fulfillment.reportIncident" | transloco }}</button>
        <button type="button" [disabled]="loading()" (click)="loadIncidents()">{{ "fulfillment.incidents" | transloco }}</button>
        <button type="button" [disabled]="loading()" (click)="revealPickupLocation(current)">{{ "fulfillment.revealPickupLocation" | transloco }}</button>
        @if (privateLocation(); as location) {
          <div role="region" [attr.aria-label]="'fulfillment.privateLocationRegion' | transloco">
            <p>{{ location.exactAddress }}</p>
            <p>{{ location.exactLat }}, {{ location.exactLng }}</p>
            @if (locationInstructions(location); as instructions) { <p>{{ instructions }}</p> }
            <button type="button" (click)="privateLocation.set(null)">{{ "fulfillment.hidePrivateLocation" | transloco }}</button>
          </div>
        }
        @if (tracking(); as currentTracking) {
          <h4>{{ "fulfillment.tracking" | transloco }}</h4>
          <p>{{ "fulfillment.status" + currentTracking.currentStage | transloco }}</p>
          <p>{{ currentTracking.quantities.reserved }} → {{ currentTracking.quantities.verifiedCompleted ?? "—" }} {{ currentTracking.quantities.unitCode }}</p>
        }
        @for (entry of history(); track entry.id) { <p>{{ entry.fromStatus ? ("fulfillment.status" + entry.fromStatus | transloco) : "—" }} → {{ "fulfillment.status" + entry.toStatus | transloco }} · {{ entry.occurredAt }} {{ entry.reason }}</p> }
        @for (incident of incidents(); track incident.id) { <p>{{ "fulfillment.incident" + incident.type | transloco }} · {{ incident.openedAt }} · {{ ("fulfillment.incidentOutcome" + (incident.outcome ?? "PENDING")) | transloco }}</p> }
        <button type="button" (click)="close()">{{ "ui.action.close" | transloco }}</button>
      </section>
    }
  `,
})
export class FulfillmentPage {
  private readonly client = inject(API_CLIENT);
  private readonly context = toSignal(inject(AUTH_ADAPTER).context, { initialValue: null });
  private controller = new AbortController();
  private sequence = 0;
  private epoch = 0;
  private intent: { key: string; submission: Submission } | null = null;
  private otpExpiryTimer: ReturnType<typeof setTimeout> | null = null;
  readonly guard = new SubmitGuard();
  readonly statuses = statusSchema.options;
  readonly incidentTypes: readonly IncidentType[] = ["FOOD_SAFETY_CONCERN", "QUANTITY_DISCREPANCY", "FAILED_PICKUP", "FAILED_DELIVERY", "OPERATOR_UNAVAILABLE", "UPSTREAM_CANCELLED_AFTER_CUSTODY", "OTHER"];
  readonly items = signal<readonly Fulfillment[]>([]);
  readonly nextCursor = signal<string | null>(null);
  readonly selected = signal<Fulfillment | null>(null);
  readonly loading = signal(false);
  readonly loaded = signal(false);
  readonly error = signal<ApiError | null>(null);
  readonly saved = signal(false);
  readonly statusFilter = signal("");
  readonly otpPurpose = signal<"PICKUP" | "DROPOFF">("PICKUP");
  readonly failureStageValue = signal<"PICKUP" | "DELIVERY">("PICKUP");
  readonly incidentType = signal<IncidentType>("OTHER");
  readonly issuedOtp = signal<z.infer<typeof otpSchema> | null>(null);
  readonly privateLocation = signal<z.infer<typeof privateLocationSchema> | null>(null);
  readonly tracking = signal<Tracking | null>(null);
  readonly history = signal<readonly History[]>([]);
  readonly incidents = signal<readonly z.infer<typeof incidentSchema>[]>([]);
  isDonor(): boolean {
    const activeId = this.context()?.activeOrganizationId;
    return this.context()?.memberships.some((membership) => membership.organizationId === activeId && membership.organizationType === "DONOR") ?? false;
  }
  isNgo(): boolean {
    const activeId = this.context()?.activeOrganizationId;
    return this.context()?.memberships.some((membership) => membership.organizationId === activeId && membership.organizationType === "NGO") ?? false;
  }
  locationInstructions(location: z.infer<typeof privateLocationSchema>): string | null {
    return "pickupInstructions" in location ? location.pickupInstructions : null;
  }
  constructor() {
    registerSessionScoped("fulfillment.workspace", () => this.clear());
    inject(DestroyRef).onDestroy(() => this.clear());
    void this.load();
  }
  async load(cursor?: string | null): Promise<void> {
    await this.run(async (sequence) => {
      const response = await this.client.get("/fulfillments", {
        query: { limit: 20, ...(this.statusFilter() ? { status: this.statusFilter() } : {}), ...(cursor ? { cursor } : {}) },
        signal: this.controller.signal,
      });
      const parsed = pageSchema.safeParse(response.body);
      if (!parsed.success) throw normalizeNonEnvelopeFailure({ kind: "contract", status: response.status, correlationIdHeader: response.correlationId });
      if (sequence === this.sequence) {
        this.items.set(cursor ? [...this.items(), ...parsed.data.items] : parsed.data.items);
        this.nextCursor.set(parsed.data.nextCursor);
        this.loaded.set(true);
      }
    });
  }
  async open(item: Fulfillment): Promise<void> {
    await this.run(async (sequence) => {
      const response = await this.client.get(`/fulfillments/${encodeURIComponent(item.id)}`, { signal: this.controller.signal });
      const parsed = fulfillmentSchema.safeParse(response.body);
      if (!parsed.success) throw normalizeNonEnvelopeFailure({ kind: "contract", status: response.status, correlationIdHeader: response.correlationId });
      if (sequence === this.sequence) {
        this.selected.set(parsed.data);
        this.privateLocation.set(null);
        this.history.set([]);
        this.tracking.set(null);
        this.incidents.set([]);
      }
    });
  }
  async loadHistory(): Promise<void> {
    const item = this.selected(); if (!item) return;
    await this.readPage(`/fulfillments/${item.id}/history`, historySchema, (data) => this.history.set(data.items));
  }
  async loadTracking(): Promise<void> {
    const item = this.selected(); if (!item) return;
    await this.run(async (sequence) => {
      const response = await this.client.get(`/fulfillments/${item.id}/tracking`, { signal: this.controller.signal });
      const parsed = trackingSchema.safeParse(response.body);
      if (!parsed.success) throw normalizeNonEnvelopeFailure({ kind: "contract", status: response.status, correlationIdHeader: response.correlationId });
      if (sequence === this.sequence) this.tracking.set(parsed.data);
    });
  }
  async loadIncidents(): Promise<void> {
    const item = this.selected(); if (!item) return;
    await this.readPage(`/fulfillments/${item.id}/incidents`, incidentPageSchema, (data) => this.incidents.set(data.items));
  }
  async revealPickupLocation(item: Fulfillment): Promise<void> {
    await this.run(async (sequence) => {
      const response = await this.client.get(`/reservations/${encodeURIComponent(item.reservationId)}/pickup-details`, { signal: this.controller.signal });
      const parsed = privateLocationSchema.safeParse(response.body);
      if (!parsed.success) throw normalizeNonEnvelopeFailure({ kind: "contract", status: response.status, correlationIdHeader: response.correlationId });
      if (sequence === this.sequence) this.privateLocation.set(parsed.data);
    });
  }
  async designateCollector(item: Fulfillment, collectorUserId: string): Promise<void> {
    if (!z.uuid().safeParse(collectorUserId).success) return;
    await this.mutate(`collector:${item.id}:${collectorUserId}`, `/fulfillments/${item.id}/collector`, { collectorUserId });
  }
  async consent(item: Fulfillment, kind: "DONOR_PICKUP_CONSENT" | "NGO_DROPOFF_CONSENT", policyVersion: string): Promise<void> {
    const version = policyVersion.trim(); if (!version || version.length > 64) return;
    await this.mutate(`consent:${item.id}:${kind}:${version}`, `/fulfillments/${item.id}/consents`, { kind, policyVersion: version });
  }
  async issueOtp(item: Fulfillment): Promise<void> {
    const purpose = this.otpPurpose();
    await this.guard.run(async () => {
      const epoch = this.epoch;
      try {
        const response = await this.client.post(`/fulfillments/${item.id}/otp`, { purpose }, this.submission(`otp:${item.id}:${purpose}`), { signal: this.controller.signal });
        const parsed = otpSchema.safeParse(response.body);
        if (!parsed.success) throw normalizeNonEnvelopeFailure({ kind: "contract", status: response.status, correlationIdHeader: response.correlationId });
        if (epoch !== this.epoch) return;
        this.issuedOtp.set(parsed.data);
        this.intent = null;
        if (this.otpExpiryTimer !== null) clearTimeout(this.otpExpiryTimer);
        const delay = Math.max(0, Date.parse(parsed.data.expiresAt) - Date.now());
        this.otpExpiryTimer = setTimeout(() => this.issuedOtp.set(null), delay);
      } catch (caught) {
        if (epoch === this.epoch) this.fail(caught);
      }
    });
  }
  async confirmPickup(item: Fulfillment, code: string): Promise<void> {
    await this.mutate(`pickup:${item.id}:${code}`, `/fulfillments/${item.id}/pickup-confirmation`, { code: code.trim() });
  }
  async quantityAction(item: Fulfillment, action: "handover" | "receipt" | "quantity-correction", quantity: string, reason: string): Promise<void> {
    const value = quantity.trim();
    if (!quantitySchema.safeParse(value).success) return;
    const body = action === "quantity-correction" ? { quantity: value, reason: reason.trim() } : { quantity: value, ...(reason.trim() ? { reason: reason.trim() } : {}) };
    if ("reason" in body && body.reason.length > 2000) return;
    await this.mutate(`${action}:${item.id}:${JSON.stringify(body)}`, `/fulfillments/${item.id}/${action}`, body);
  }
  async reportFailure(item: Fulfillment, stage: string, reason: string): Promise<void> {
    const value = reason.trim(); if (!value || value.length > 2000) return;
    if (stage !== "PICKUP" && stage !== "DELIVERY") return;
    await this.mutate(`failure:${item.id}:${stage}:${value}`, `/fulfillments/${item.id}/failure`, { stage, reason: value });
  }
  async reportIncident(item: Fulfillment, type: string, reason: string): Promise<void> {
    if (!this.incidentTypes.includes(type as IncidentType)) return;
    const value = reason.trim(); if (!value || value.length > 2000) return;
    await this.mutate(`incident:${item.id}:${type}:${value}`, `/fulfillments/${item.id}/incidents`, { type, reason: value });
  }
  close(): void {
    this.epoch++;
    this.sequence++;
    this.loading.set(false);
    if (this.otpExpiryTimer !== null) clearTimeout(this.otpExpiryTimer);
    this.otpExpiryTimer = null;
    this.selected.set(null);
    this.privateLocation.set(null);
    this.issuedOtp.set(null);
    this.tracking.set(null);
    this.history.set([]);
    this.incidents.set([]);
  }
  private submission(key: string): Submission {
    if (this.intent?.key !== key) this.intent = { key, submission: createSubmission() };
    return this.intent.submission;
  }
  private async mutate(key: string, path: string, body: unknown): Promise<void> {
    await this.guard.run(async () => {
      const epoch = this.epoch;
      this.error.set(null); this.saved.set(false);
      try {
        const response = await this.client.post(path, body, this.submission(key), { signal: this.controller.signal });
        const parsed = fulfillmentSchema.safeParse(response.body);
        if (!parsed.success) throw normalizeNonEnvelopeFailure({ kind: "contract", status: response.status, correlationIdHeader: response.correlationId });
        if (epoch !== this.epoch) return;
        this.intent = null; this.saved.set(true); this.selected.set(parsed.data); await this.load();
      } catch (caught) { if (epoch === this.epoch) this.fail(caught); }
    });
  }
  private async readPage<T extends { items: readonly unknown[]; nextCursor: string | null }>(path: string, schema: z.ZodType<T>, accept: (data: T) => void): Promise<void> {
    await this.run(async (sequence) => {
      const response = await this.client.get(path, { query: { limit: 20 }, signal: this.controller.signal });
      const parsed = schema.safeParse(response.body);
      if (!parsed.success) throw normalizeNonEnvelopeFailure({ kind: "contract", status: response.status, correlationIdHeader: response.correlationId });
      if (sequence === this.sequence) accept(parsed.data);
    });
  }
  private async run(request: (sequence: number) => Promise<void>): Promise<void> {
    const sequence = ++this.sequence; this.error.set(null); this.loading.set(true);
    try { await request(sequence); } catch (caught) { if (sequence === this.sequence) this.fail(caught); }
    finally { if (sequence === this.sequence) this.loading.set(false); }
  }
  private fail(caught: unknown): void { this.error.set(isApiError(caught) ? caught : normalizeNonEnvelopeFailure({ kind: "contract" })); }
  private clear(): void {
    this.epoch++; this.sequence++; this.controller.abort(); this.controller = new AbortController();
    if (this.otpExpiryTimer !== null) clearTimeout(this.otpExpiryTimer);
    this.otpExpiryTimer = null;
    this.items.set([]); this.selected.set(null); this.privateLocation.set(null); this.issuedOtp.set(null);
    this.history.set([]); this.tracking.set(null); this.incidents.set([]); this.nextCursor.set(null);
    this.loading.set(false); this.loaded.set(false); this.error.set(null); this.saved.set(false); this.intent = null;
  }
}

const incidentSchema = z.object({
  id: z.uuid(),
  type: z.enum(["FOOD_SAFETY_CONCERN", "QUANTITY_DISCREPANCY", "FAILED_PICKUP", "FAILED_DELIVERY", "OPERATOR_UNAVAILABLE", "UPSTREAM_CANCELLED_AFTER_CUSTODY", "OTHER"]),
  reason: z.string(),
  openedByUserId: z.uuid(),
  openedAt: z.iso.datetime({ offset: true }),
  resolvedByUserId: z.uuid().nullable(),
  resolvedAt: z.iso.datetime({ offset: true }).nullable(),
  outcome: z.enum(["RESUME", "TERMINATE"]).nullable(),
  resolutionReason: z.string().nullable(),
}).strict();
const incidentPageSchema = z.object({ items: z.array(incidentSchema), nextCursor: z.string().nullable() });
