import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  inject,
  signal,
} from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import { TranslocoPipe } from "@jsverse/transloco";
import { AUTH_ADAPTER, registerSessionScoped } from "@pantryloop/frontend/core/auth";
import {
  API_CLIENT,
  createSubmission,
  normalizeNonEnvelopeFailure,
  type Submission,
} from "@pantryloop/frontend/core/api";
import { SubmitGuard } from "@pantryloop/frontend/shared/forms";
import { isApiError, type ApiError } from "@pantryloop/frontend/shared/models";
import { z } from "zod";

const taskSchema = z.object({
  id: z.uuid(),
  fulfillmentId: z.uuid(),
  donationId: z.uuid(),
  status: z.string(),
  isHeld: z.boolean(),
  reservedQuantity: z.string().regex(/^\d{1,9}(\.\d{1,3})?$/),
  unitCode: z.string(),
  claimedByOrgId: z.uuid().nullable(),
  foodSummary: z.string().nullable(),
  pickupLocality: z.string().nullable(),
  collectionDeadline: z.iso.datetime({ offset: true }).nullable(),
  assignments: z.array(z.object({
    id: z.uuid(),
    partnerOrgId: z.uuid(),
    operatorUserId: z.uuid(),
    assignmentMode: z.enum(["ADMIN_ASSIGNED", "SELF_ASSIGNED"]),
  }).strict()),
  createdAt: z.iso.datetime({ offset: true }),
}).strict();
const taskPageSchema = z.object({ items: z.array(taskSchema), nextCursor: z.string().nullable() });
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
type DeliveryTask = z.infer<typeof taskSchema>;
type PrivateLocation = z.infer<typeof privateLocationSchema>;

@Component({
  standalone: true,
  imports: [TranslocoPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2>{{ "delivery-operations.title" | transloco }}</h2>
    <p>{{ "delivery-operations.locationPrivacy" | transloco }}</p>
    @if (error(); as currentError) {
      <div role="alert">
        <p>{{ currentError.i18nKey | transloco }} <code>{{ currentError.code }}</code></p>
        @if (currentError.correlationId) { <p>{{ "ui.state.error.supportReference" | transloco }}: {{ currentError.correlationId }}</p> }
        <button type="button" [disabled]="loading() || guard.pending()" (click)="load()">{{ "ui.state.retry" | transloco }}</button>
      </div>
    }
    @if (loading()) { <p role="status">{{ "ui.state.loading.label" | transloco }}</p> }
    @if (saved()) { <p role="status">{{ "delivery-operations.saved" | transloco }}</p> }
    <label for="delivery-status">{{ "delivery-operations.statusFilter" | transloco }}</label>
    <select #status id="delivery-status" [value]="statusFilter()" (change)="statusFilter.set(status.value); load()">
      <option value="">{{ "delivery-operations.allStatuses" | transloco }}</option>
      @for (value of statuses; track value) { <option [value]="value">{{ value }}</option> }
    </select>
    @for (task of items(); track task.id) {
      <article>
        <h3>{{ task.foodSummary || task.donationId }}</h3>
        <p>{{ task.status }} · {{ task.reservedQuantity }} {{ task.unitCode }}</p>
        @if (task.pickupLocality) { <p>{{ "delivery-operations.approximateArea" | transloco }}: {{ task.pickupLocality }}</p> }
        @if (task.collectionDeadline) { <p>{{ "delivery-operations.deadline" | transloco }}: {{ task.collectionDeadline }}</p> }
        @if (task.isHeld) { <p role="alert">{{ "delivery-operations.held" | transloco }}</p> }
        <button type="button" [disabled]="guard.pending()" (click)="open(task)">{{ "delivery-operations.details" | transloco }}</button>
      </article>
    } @empty { @if (loaded()) { <p>{{ "delivery-operations.empty" | transloco }}</p> } }
    @if (nextCursor()) { <button type="button" [disabled]="loading()" (click)="load(nextCursor())">{{ "delivery-operations.next" | transloco }}</button> }

    @if (selected(); as task) {
      <section>
        <h3>{{ "delivery-operations.taskDetails" | transloco }}</h3>
        <p>{{ task.status }} · {{ task.reservedQuantity }} {{ task.unitCode }}</p>
        <p>{{ "delivery-operations.claimedBy" | transloco }}: {{ task.claimedByOrgId || "—" }}</p>
        @if (task.isHeld) { <p role="alert">{{ "delivery-operations.held" | transloco }}</p> }
        @if (isAdmin()) {
          <label for="delivery-partner">{{ "delivery-operations.partnerOrgId" | transloco }}</label>
          <input #partner id="delivery-partner" maxlength="36" />
          <button type="button" [disabled]="guard.pending()" (click)="claim(task, partner.value)">{{ "delivery-operations.claim" | transloco }}</button>
          <label for="delivery-operator">{{ "delivery-operations.operatorUserId" | transloco }}</label>
          <input #operator id="delivery-operator" maxlength="36" />
          <button type="button" [disabled]="guard.pending() || !operator.value" (click)="assign(task, operator.value, partner.value)">{{ "delivery-operations.assign" | transloco }}</button>
          <label for="delivery-admin-reason">{{ "delivery-operations.reason" | transloco }}</label>
          <textarea #adminReason id="delivery-admin-reason" maxlength="2000"></textarea>
          <button type="button" [disabled]="guard.pending() || !adminReason.value.trim()" (click)="reopen(task, adminReason.value)">{{ "delivery-operations.reopen" | transloco }}</button>
        }
        @if (isOperator()) {
          <button type="button" [disabled]="guard.pending()" (click)="accept(task)">{{ "delivery-operations.accept" | transloco }}</button>
          <label for="delivery-decline-reason">{{ "delivery-operations.reason" | transloco }}</label>
          <textarea #declineReason id="delivery-decline-reason" maxlength="2000"></textarea>
          <button type="button" [disabled]="guard.pending() || !declineReason.value.trim()" (click)="decline(task, declineReason.value)">{{ "delivery-operations.decline" | transloco }}</button>
          <label for="delivery-quantity">{{ "delivery-operations.quantity" | transloco }}</label>
          <input #quantity id="delivery-quantity" inputmode="decimal" maxlength="13" />
          <label for="delivery-code">{{ "delivery-operations.otp" | transloco }}</label>
          <input #code id="delivery-code" maxlength="64" autocomplete="one-time-code" />
          <label for="delivery-reason">{{ "delivery-operations.reason" | transloco }}</label>
          <textarea #reason id="delivery-reason" maxlength="2000"></textarea>
          <button type="button" [disabled]="guard.pending() || !quantity.value" (click)="pickup(task, quantity.value)">{{ "delivery-operations.confirmPickup" | transloco }}</button>
          <button type="button" [disabled]="guard.pending() || !quantity.value" (click)="deliver(task, quantity.value, code.value, reason.value)">{{ "delivery-operations.confirmDropoff" | transloco }}</button>
        }
        <button type="button" [disabled]="loading()" (click)="revealRoute(task)">{{ "delivery-operations.revealRoute" | transloco }}</button>
        @if (privateLocation(); as location) {
          <div role="region" [attr.aria-label]="'delivery-operations.privateLocation' | transloco">
            <p>{{ location.exactAddress }}</p><p>{{ location.exactLat }}, {{ location.exactLng }}</p>
            @if (locationInstructions(location); as instructions) { <p>{{ instructions }}</p> }
            <button type="button" (click)="privateLocation.set(null)">{{ "delivery-operations.hideLocation" | transloco }}</button>
          </div>
        }
        <ul>
          @for (assignment of task.assignments; track assignment.id) {
            <li>{{ assignment.assignmentMode }} · {{ assignment.operatorUserId }}</li>
          }
        </ul>
        <button type="button" (click)="close()">{{ "ui.action.close" | transloco }}</button>
      </section>
    }
  `,
})
export class DeliveryOperationsPage {
  private readonly client = inject(API_CLIENT);
  private readonly context = toSignal(inject(AUTH_ADAPTER).context, { initialValue: null });
  private controller = new AbortController();
  private sequence = 0;
  private intent: { key: string; submission: Submission } | null = null;
  readonly guard = new SubmitGuard();
  readonly statuses = ["TASK_OPEN", "TASK_ASSIGNED", "OPERATOR_ACCEPTED", "PICKED_UP", "DELIVERED", "COMPLETED", "CANCELLED", "FAILED_PICKUP", "FAILED_DELIVERY"] as const;
  readonly items = signal<readonly DeliveryTask[]>([]);
  readonly nextCursor = signal<string | null>(null);
  readonly selected = signal<DeliveryTask | null>(null);
  readonly loading = signal(false);
  readonly loaded = signal(false);
  readonly error = signal<ApiError | null>(null);
  readonly saved = signal(false);
  readonly statusFilter = signal("");
  readonly privateLocation = signal<PrivateLocation | null>(null);
  locationInstructions(location: PrivateLocation): string | null {
    return "pickupInstructions" in location ? location.pickupInstructions : null;
  }
  isAdmin(): boolean {
    const activeId = this.context()?.activeOrganizationId;
    return this.context()?.memberships.some((membership) => membership.organizationId === activeId && membership.role === "DELIVERY_ADMIN") ?? false;
  }
  isOperator(): boolean {
    const activeId = this.context()?.activeOrganizationId;
    return this.context()?.memberships.some((membership) => membership.organizationId === activeId && membership.role === "DELIVERY_OPERATOR") ?? false;
  }
  constructor() {
    registerSessionScoped("delivery-operations.workspace", () => this.clear());
    inject(DestroyRef).onDestroy(() => this.clear());
    void this.load();
  }
  async load(cursor?: string | null): Promise<void> {
    await this.run(async (sequence) => {
      const response = await this.client.get("/delivery-tasks", {
        query: { limit: 20, ...(this.statusFilter() ? { status: this.statusFilter() } : {}), ...(cursor ? { cursor } : {}) },
        signal: this.controller.signal,
      });
      const parsed = taskPageSchema.safeParse(response.body);
      if (!parsed.success) throw normalizeNonEnvelopeFailure({ kind: "contract", status: response.status, correlationIdHeader: response.correlationId });
      if (sequence === this.sequence) {
        this.items.set(cursor ? [...this.items(), ...parsed.data.items] : parsed.data.items);
        this.nextCursor.set(parsed.data.nextCursor);
        this.loaded.set(true);
      }
    });
  }
  async open(task: DeliveryTask): Promise<void> {
    await this.run(async (sequence) => {
      const response = await this.client.get(`/delivery-tasks/${task.id}`, { signal: this.controller.signal });
      const parsed = taskSchema.safeParse(response.body);
      if (!parsed.success) throw normalizeNonEnvelopeFailure({ kind: "contract", status: response.status, correlationIdHeader: response.correlationId });
      if (sequence === this.sequence) { this.selected.set(parsed.data); this.privateLocation.set(null); }
    });
  }
  async claim(task: DeliveryTask, partnerOrgId: string): Promise<void> {
    if (partnerOrgId && !z.uuid().safeParse(partnerOrgId.trim()).success) return;
    await this.mutate(`claim:${task.id}:${partnerOrgId}`, `/delivery-tasks/${task.id}/claim`, partnerOrgId ? { partnerOrgId: partnerOrgId.trim() } : {});
  }
  async assign(task: DeliveryTask, operatorUserId: string, partnerOrgId: string): Promise<void> {
    const operator = operatorUserId.trim(); const partner = partnerOrgId.trim();
    if (!z.uuid().safeParse(operator).success || (partner && !z.uuid().safeParse(partner).success)) return;
    await this.mutate(`assign:${task.id}:${operator}:${partner}`, `/delivery-tasks/${task.id}/assign`, { operatorUserId: operator, ...(partner ? { partnerOrgId: partner } : {}) });
  }
  async accept(task: DeliveryTask): Promise<void> { await this.mutate(`accept:${task.id}`, `/delivery-tasks/${task.id}/accept`, {}); }
  async decline(task: DeliveryTask, reason: string): Promise<void> { const value = reason.trim(); if (!value || value.length > 2000) return; await this.mutate(`decline:${task.id}:${value}`, `/delivery-tasks/${task.id}/decline`, { reason: value }); }
  async reopen(task: DeliveryTask, reason: string): Promise<void> { const value = reason.trim(); if (!value || value.length > 2000) return; await this.mutate(`reopen:${task.id}:${value}`, `/delivery-tasks/${task.id}/reopen`, { reason: value }); }
  async pickup(task: DeliveryTask, quantity: string): Promise<void> { const value = quantity.trim(); if (!/^\d{1,9}(\.\d{1,3})?$/.test(value) || Number(value) <= 0) return; await this.mutate(`pickup:${task.id}:${value}`, `/delivery-tasks/${task.id}/pickup`, { quantity: value }); }
  async deliver(task: DeliveryTask, quantity: string, code: string, reason: string): Promise<void> {
    const value = quantity.trim(); const note = reason.trim(); if (!/^\d{1,9}(\.\d{1,3})?$/.test(value) || Number(value) <= 0 || note.length > 2000) return;
    await this.mutate(`deliver:${task.id}:${value}:${code}:${note}`, `/delivery-tasks/${task.id}/deliver`, { quantity: value, ...(code.trim() ? { code: code.trim() } : {}), ...(note ? { reason: note } : {}) });
  }
  async revealRoute(task: DeliveryTask): Promise<void> {
    await this.run(async () => {
      const response = await this.client.get(`/delivery-tasks/${task.id}/route-details`, { signal: this.controller.signal });
      const parsed = privateLocationSchema.safeParse(response.body);
      if (!parsed.success) throw normalizeNonEnvelopeFailure({ kind: "contract", status: response.status, correlationIdHeader: response.correlationId });
      this.privateLocation.set(parsed.data);
    });
  }
  close(): void { this.selected.set(null); this.privateLocation.set(null); }
  private async mutate(key: string, path: string, body: unknown): Promise<void> {
    await this.guard.run(async () => {
      this.error.set(null); this.saved.set(false);
      if (this.intent?.key !== key) this.intent = { key, submission: createSubmission() };
      try {
        const response = await this.client.post(path, body, this.intent.submission, { signal: this.controller.signal });
        if (!fulfillmentResponseSchema.safeParse(response.body).success) throw normalizeNonEnvelopeFailure({ kind: "contract", status: response.status, correlationIdHeader: response.correlationId });
        this.intent = null; this.saved.set(true); await this.load();
      } catch (caught) { this.fail(caught); }
    });
  }
  private async run(request: (sequence: number) => Promise<void>): Promise<void> {
    const sequence = ++this.sequence; this.error.set(null); this.loading.set(true);
    try { await request(sequence); } catch (caught) { if (sequence === this.sequence) this.fail(caught); }
    finally { if (sequence === this.sequence) this.loading.set(false); }
  }
  private fail(caught: unknown): void { this.error.set(isApiError(caught) ? caught : normalizeNonEnvelopeFailure({ kind: "contract" })); }
  private clear(): void {
    this.sequence++; this.controller.abort(); this.controller = new AbortController();
    this.items.set([]); this.selected.set(null); this.privateLocation.set(null); this.nextCursor.set(null);
    this.loading.set(false); this.loaded.set(false); this.error.set(null); this.saved.set(false); this.intent = null;
  }
}

const fulfillmentResponseSchema = z.object({ id: z.uuid() }).strip();
