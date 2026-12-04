import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  effect,
  inject,
  signal,
} from "@angular/core";
import { TranslocoPipe } from "@jsverse/transloco";
import {
  createSubmission,
  normalizeNonEnvelopeFailure,
  type Submission,
} from "@pantryloop/frontend/core/api";
import { registerSessionScoped, roleGuard } from "@pantryloop/frontend/core/auth";
import { SubmitGuard } from "@pantryloop/frontend/shared/forms";
import { isApiError, type ApiError } from "@pantryloop/frontend/shared/models";
import { ButtonComponent } from "@pantryloop/frontend/shared/ui";
import {
  OrganizationApi,
  type OrganizationStatusHistoryEntry,
  type ReviewQueueCase,
  type VerificationCase,
  type VerificationDocument,
} from "./organization-api.ts";
import { OrganizationStore } from "./organization-store.ts";

function apiError(caught: unknown): ApiError {
  return isApiError(caught)
    ? caught
    : normalizeNonEnvelopeFailure({ kind: "contract" });
}

@Component({
  standalone: true,
  selector: "pl-organization-verification",
  imports: [TranslocoPipe, ButtonComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2>{{ "organization.verificationTitle" | transloco }}</h2>
    @if (error(); as failure) {
      <div role="alert">
        <p>{{ failure.i18nKey | transloco }} <code>{{ failure.code }}</code></p>
        @if (failure.correlationId) {
          <p>
            {{ "ui.state.error.supportReference" | transloco }}:
            {{ failure.correlationId }}
          </p>
        }
        <pl-button
          variant="secondary"
          [disabled]="loading() || guard.pending()"
          (click)="load()"
          >{{ "ui.state.retry" | transloco }}</pl-button
        >
      </div>
    }
    @if (loading()) {
      <p role="status">{{ "ui.state.loading.label" | transloco }}</p>
    }
    @if (saved()) {
      <p role="status">{{ "organization.saved" | transloco }}</p>
    }
    @if (workspace.profile(); as profile) {
      <p>
        {{ "organization.status" + profile.status | transloco }}
      </p>
      @if (workspace.canEdit()) {
        @if (canOpenCase()) {
          <pl-button
            [disabled]="guard.pending()"
            (click)="openCase()"
            >{{ "organization.openVerificationCase" | transloco }}</pl-button
          >
        }
        @if (cases().length === 0 && !loading()) {
          <p>{{ "organization.noVerificationCases" | transloco }}</p>
        }
        <ul>
          @for (item of cases(); track item.id) {
            <li>
              <button
                type="button"
                class="case-select"
                [attr.aria-current]="selectedCaseId() === item.id ? 'true' : null"
                (click)="selectCase(item.id)"
              >
                {{ "organization.verificationAttempt" | transloco }}
                {{ item.attemptNumber }} -
                {{ "organization.caseStatus" + item.status | transloco }}
              </button>
              <p>
                {{ "organization.createdAt" | transloco }}: {{ item.createdAt }}
              </p>
              @if (item.decisionReason) {
                <p>{{ "organization.decisionReason" | transloco }}: {{ item.decisionReason }}</p>
              }
            </li>
          }
        </ul>
        @if (selectedCase(); as item) {
          @if (item.status === "DRAFT") {
            <section aria-labelledby="verification-documents-heading">
              <h3 id="verification-documents-heading">
                {{ "organization.verificationDocuments" | transloco }}
              </h3>
              <p>{{ "organization.verificationUploadHelp" | transloco }}</p>
              <label for="verification-document-type">
                {{ "organization.documentType" | transloco }}
              </label>
              <input
                #documentType
                id="verification-document-type"
                type="text"
                maxlength="64"
                [disabled]="guard.pending()"
              />
              <label for="verification-file">
                {{ "organization.chooseDocument" | transloco }}
              </label>
              <input
                #fileInput
                id="verification-file"
                type="file"
                [disabled]="guard.pending()"
              />
              <pl-button
                variant="secondary"
                [disabled]="guard.pending() || !fileInput.files?.length || !documentType.value.trim()"
                (click)="upload(item.id, documentType.value, fileInput)"
                >{{ "organization.uploadDocument" | transloco }}</pl-button
              >
            </section>
          }
          @if (documents().length > 0) {
            <h3>{{ "organization.verificationDocuments" | transloco }}</h3>
            <ul>
              @for (document of documents(); track document.id) {
                <li>
                  {{ document.documentType }} -
                  {{ document.contentType }} -
                  {{ document.sizeBytes }} {{ "organization.bytes" | transloco }}
                  <pl-button
                    variant="text"
                    [disabled]="guard.pending()"
                    (click)="requestDocumentAccess(item.id, document.id)"
                    >{{ "organization.viewDocument" | transloco }}</pl-button
                  >
                  @if (item.status === "DRAFT") {
                    <pl-button
                      variant="text"
                      [disabled]="guard.pending()"
                      (click)="deleteDocument(item.id, document.id)"
                      >{{ "organization.deleteDocument" | transloco }}</pl-button
                    >
                  }
                </li>
              }
            </ul>
          }
          @if (documentGrant(); as grant) {
            <p role="status">
              {{ "organization.documentLinkExpires" | transloco }}
              {{ grant.expiresInSeconds }}
              {{ "organization.seconds" | transloco }}
              <a [href]="grant.url" target="_blank" rel="noopener noreferrer">
                {{ "organization.openSignedDocument" | transloco }}
              </a>
            </p>
          }
          @if (item.status === "DRAFT") {
            <p>{{ "organization.submitVerificationHelp" | transloco }}</p>
            <pl-button
              [disabled]="guard.pending()"
              (click)="submitCase(item.id)"
              >{{ "organization.submitVerification" | transloco }}</pl-button
            >
          }
        }
      } @else {
        <p>{{ "organization.adminOnly" | transloco }}</p>
      }
    } @else {
      <p>{{ "organization.selectOrganization" | transloco }}</p>
    }
    <h3>{{ "organization.statusHistory" | transloco }}</h3>
    <ol>
      @for (entry of statusHistory(); track entry.id) {
        <li>
          {{ entry.fromStatus }} → {{ entry.toStatus }} -
          {{ entry.occurredAt }}
        </li>
      }
    </ol>
  `,
  styles: `
    :host {
      display: block;
      max-inline-size: 64rem;
      overflow-wrap: anywhere;
    }
    input {
      box-sizing: border-box;
      display: block;
      inline-size: 100%;
      max-inline-size: 32rem;
      min-block-size: 2.75rem;
      margin-block: var(--pl-space-2) var(--pl-space-4);
      font: inherit;
    }
    li {
      margin-block: var(--pl-space-3);
    }
    .case-select {
      min-block-size: 2.75rem;
      font: inherit;
    }
  `,
})
export class OrganizationVerificationComponent {
  protected readonly workspace = inject(OrganizationStore);
  private readonly api = inject(OrganizationApi);
  protected readonly guard = new SubmitGuard();
  protected readonly cases = signal<readonly VerificationCase[]>([]);
  protected readonly documents = signal<readonly VerificationDocument[]>([]);
  protected readonly statusHistory =
    signal<readonly OrganizationStatusHistoryEntry[]>([]);
  protected readonly selectedCaseId = signal<string | null>(null);
  protected readonly documentGrant = signal<{
    readonly url: string;
    readonly expiresInSeconds: number;
  } | null>(null);
  protected readonly error = signal<ApiError | null>(null);
  protected readonly loading = signal(false);
  protected readonly saved = signal(false);
  private controller = new AbortController();
  private epoch = 0;
  private organizationId: string | null = null;
  private intent: { readonly key: string; readonly submission: Submission } | null =
    null;
  private accessTimeout: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    const clear = () => this.clear();
    registerSessionScoped("organization.verification", clear);
    inject(DestroyRef).onDestroy(clear);
    effect(() => {
      const id = this.workspace.profile()?.id ?? null;
      if (id !== this.organizationId) {
        this.clear();
        this.organizationId = id;
        if (id !== null) void this.load();
      }
    });
  }

  protected selectedCase(): VerificationCase | null {
    const id = this.selectedCaseId();
    return this.cases().find((item) => item.id === id) ?? null;
  }

  protected canOpenCase(): boolean {
    const profile = this.workspace.profile();
    return (
      this.workspace.canEdit() &&
      profile !== null &&
      (profile.status === "PENDING" || profile.status === "REJECTED") &&
      !this.cases().some((item) =>
        ["DRAFT", "SUBMITTED", "IN_REVIEW"].includes(item.status),
      )
    );
  }

  private clearAccessGrant(): void {
    if (this.accessTimeout !== null) clearTimeout(this.accessTimeout);
    this.accessTimeout = null;
    this.documentGrant.set(null);
  }

  private clear(): void {
    this.epoch++;
    this.controller.abort();
    this.controller = new AbortController();
    this.cases.set([]);
    this.documents.set([]);
    this.statusHistory.set([]);
    this.selectedCaseId.set(null);
    this.clearAccessGrant();
    this.error.set(null);
    this.loading.set(false);
    this.saved.set(false);
    this.intent = null;
  }

  protected async load(): Promise<void> {
    const id = this.workspace.profile()?.id;
    if (id === undefined) return;
    const epoch = this.epoch;
    this.loading.set(true);
    this.error.set(null);
    try {
      const [cases, history] = await Promise.all([
        this.api.verificationCases(id, this.controller.signal),
        this.api.statusHistory(id, this.controller.signal),
      ]);
      if (epoch !== this.epoch) return;
      this.cases.set(cases);
      this.statusHistory.set(history);
      if (
        this.selectedCaseId() === null ||
        !cases.some((item) => item.id === this.selectedCaseId())
      ) {
        this.selectedCaseId.set(cases[0]?.id ?? null);
      }
      this.saved.set(false);
    } catch (caught) {
      if (epoch === this.epoch) this.error.set(apiError(caught));
    } finally {
      if (epoch === this.epoch) this.loading.set(false);
    }
  }

  protected selectCase(id: string): void {
    this.selectedCaseId.set(id);
    this.documents.set([]);
    this.clearAccessGrant();
  }

  private async mutate<T>(
    key: unknown,
    action: (submission: Submission, signal: AbortSignal) => Promise<T>,
    complete: (result: T) => Promise<void> | void,
  ): Promise<void> {
    await this.guard.run(async () => {
      const epoch = this.epoch;
      const identity = JSON.stringify(key);
      if (this.intent?.key !== identity) {
        this.intent = { key: identity, submission: createSubmission() };
      }
      const intent = this.intent;
      if (intent === null) throw new Error("Missing verification submission");
      this.error.set(null);
      this.saved.set(false);
      try {
        const result = await action(intent.submission, this.controller.signal);
        if (epoch !== this.epoch) return;
        await complete(result);
        if (epoch !== this.epoch) return;
        this.intent = null;
        this.saved.set(true);
      } catch (caught) {
        if (epoch === this.epoch) this.error.set(apiError(caught));
      }
    });
  }

  protected async openCase(): Promise<void> {
    const id = this.workspace.profile()?.id;
    if (id === undefined || !this.canOpenCase()) return;
    await this.mutate(
      ["open-verification", id],
      (submission, signal) =>
        this.api.openVerificationCase(id, submission, signal),
      async (result) => {
        await this.load();
        this.selectedCaseId.set(result.id);
      },
    );
  }

  protected async upload(
    caseId: string,
    type: string,
    input: HTMLInputElement,
  ): Promise<void> {
    const id = this.workspace.profile()?.id;
    const file = input.files?.[0];
    const documentType = type.trim();
    if (
      id === undefined ||
      file === undefined ||
      documentType.length === 0 ||
      documentType.length > 64
    ) {
      return;
    }
    await this.mutate(
      ["verification-document", id, caseId, documentType, file.name, file.size, file.lastModified],
      (submission, signal) =>
        this.api.uploadVerificationDocument(
          id,
          caseId,
          documentType,
          file,
          submission,
          signal,
        ),
      (result) => {
        this.documents.update((items) => [...items, result]);
        input.value = "";
      },
    );
  }

  protected async deleteDocument(
    caseId: string,
    documentId: string,
  ): Promise<void> {
    const id = this.workspace.profile()?.id;
    if (id === undefined || this.selectedCase()?.status !== "DRAFT") return;
    await this.mutate(
      ["delete-verification-document", id, caseId, documentId],
      async (submission, signal) => {
        await this.api.deleteVerificationDocument(
          id,
          caseId,
          documentId,
          submission,
          signal,
        );
        return documentId;
      },
      (deletedId) => {
        this.documents.update((items) =>
          items.filter((item) => item.id !== deletedId),
        );
        this.clearAccessGrant();
      },
    );
  }

  protected async requestDocumentAccess(
    caseId: string,
    documentId: string,
  ): Promise<void> {
    const id = this.workspace.profile()?.id;
    if (id === undefined || this.guard.pending()) return;
    this.clearAccessGrant();
    const epoch = this.epoch;
    try {
      const grant = await this.api.verificationDocumentAccess(
        id,
        caseId,
        documentId,
        this.controller.signal,
      );
      if (epoch !== this.epoch) return;
      this.documentGrant.set(grant);
      this.accessTimeout = setTimeout(
        () => this.clearAccessGrant(),
        grant.expiresInSeconds * 1000,
      );
    } catch (caught) {
      if (epoch === this.epoch) this.error.set(apiError(caught));
    }
  }

  protected async submitCase(caseId: string): Promise<void> {
    const id = this.workspace.profile()?.id;
    if (id === undefined || this.selectedCase()?.status !== "DRAFT") return;
    await this.mutate(
      ["submit-verification", id, caseId],
      (submission, signal) =>
        this.api.submitVerificationCase(id, caseId, submission, signal),
      async () => {
        this.documents.set([]);
        await this.load();
      },
    );
  }
}

@Component({
  standalone: true,
  selector: "pl-organization-review-queue",
  imports: [TranslocoPipe, ButtonComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2>{{ "organization.reviewQueue" | transloco }}</h2>
    @if (error(); as failure) {
      <div role="alert">
        <p>{{ failure.i18nKey | transloco }} <code>{{ failure.code }}</code></p>
        @if (failure.correlationId) {
          <p>
            {{ "ui.state.error.supportReference" | transloco }}:
            {{ failure.correlationId }}
          </p>
        }
        <pl-button
          variant="secondary"
          [disabled]="loading() || guard.pending()"
          (click)="load()"
          >{{ "ui.state.retry" | transloco }}</pl-button
        >
      </div>
    }
    @if (loading()) {
      <p role="status">{{ "ui.state.loading.label" | transloco }}</p>
    }
    @if (saved()) {
      <p role="status">{{ "organization.saved" | transloco }}</p>
    }
    @if (loaded() && cases().length === 0) {
      <p>{{ "organization.noReviewCases" | transloco }}</p>
    }
    <ul>
      @for (item of cases(); track item.id) {
        <li>
          <button type="button" class="case-select" (click)="select(item)">
            {{ item.organizationId }} -
            {{ "organization.verificationAttempt" | transloco }}
            {{ item.attemptNumber }} -
            {{ "organization.caseStatus" + item.status | transloco }}
          </button>
          <p>
            {{ "organization.reviewer" | transloco }}:
            {{ item.reviewerUserId ?? ("organization.unassigned" | transloco) }}
          </p>
          <p>{{ "organization.createdAt" | transloco }}: {{ item.createdAt }}</p>
        </li>
      }
    </ul>
    @if (nextCursor()) {
      <pl-button
        variant="secondary"
        [disabled]="loading() || guard.pending()"
        (click)="load(nextCursor())"
        >{{ "organization.nextReviewPage" | transloco }}</pl-button
      >
    }
    @if (selected(); as item) {
      <section aria-labelledby="review-actions-heading">
        <h3 id="review-actions-heading">
          {{ "organization.reviewActions" | transloco }}
        </h3>
        <p>{{ "organization.documentMetadataUnavailable" | transloco }}</p>
        @if (item.status === "SUBMITTED") {
          <pl-button
            [disabled]="guard.pending()"
            (click)="review('start-review', item.id)"
            >{{ "organization.startReview" | transloco }}</pl-button
          >
        }
        @if (item.status === "IN_REVIEW") {
          @if (confirming() !== "approve") {
            <pl-button
              [disabled]="guard.pending()"
              (click)="confirming.set('approve')"
              >{{ "organization.approve" | transloco }}</pl-button
            >
          } @else {
            <p>{{ "organization.confirmApprove" | transloco }}</p>
            <pl-button
              [disabled]="guard.pending()"
              (click)="review('approve', item.id)"
              >{{ "organization.confirm" | transloco }}</pl-button
            >
            <pl-button variant="text" (click)="confirming.set(null)">
              {{ "organization.cancel" | transloco }}
            </pl-button>
          }
          <label for="review-rejection-reason">
            {{ "organization.rejectionReason" | transloco }}
          </label>
          <textarea
            #rejection
            id="review-rejection-reason"
            maxlength="500"
            [disabled]="guard.pending()"
          ></textarea>
          <pl-button
            variant="secondary"
            [disabled]="guard.pending() || !rejection.value.trim()"
            (click)="review('reject', item.id, rejection.value)"
            >{{ "organization.reject" | transloco }}</pl-button
          >
        }
        <h3>{{ "organization.statusManagement" | transloco }}</h3>
        <label for="status-reason">{{ "organization.statusReason" | transloco }}</label>
        <textarea
          #statusReason
          id="status-reason"
          maxlength="500"
          [disabled]="guard.pending()"
        ></textarea>
        <p>{{ "organization.currentStatus" | transloco }}: {{ organizationStatus() ?? "—" }}</p>
        <pl-button
          variant="secondary"
          [disabled]="guard.pending() || !statusReason.value.trim()"
          (click)="manageStatus(item.organizationId, 'suspend', statusReason.value)"
          >{{ "organization.suspend" | transloco }}</pl-button
        >
        <pl-button
          variant="secondary"
          [disabled]="guard.pending() || !statusReason.value.trim()"
          (click)="manageStatus(item.organizationId, 'reactivate', statusReason.value)"
          >{{ "organization.reactivate" | transloco }}</pl-button
        >
        <h3>{{ "organization.statusHistory" | transloco }}</h3>
        <ol>
          @for (entry of statusHistory(); track entry.id) {
            <li>
              {{ entry.fromStatus }} → {{ entry.toStatus }} -
              {{ entry.occurredAt }}
              @if (entry.reason) { - {{ entry.reason }} }
            </li>
          }
        </ol>
      </section>
    }
  `,
  styles: `
    :host {
      display: block;
      max-inline-size: 64rem;
      overflow-wrap: anywhere;
    }
    textarea {
      box-sizing: border-box;
      display: block;
      inline-size: 100%;
      max-inline-size: 40rem;
      min-block-size: 5rem;
      margin-block: var(--pl-space-2) var(--pl-space-4);
      font: inherit;
    }
    li {
      margin-block: var(--pl-space-3);
    }
    .case-select {
      min-block-size: 2.75rem;
      font: inherit;
      overflow-wrap: anywhere;
    }
  `,
})
export class OrganizationReviewQueueComponent {
  private readonly api = inject(OrganizationApi);
  protected readonly guard = new SubmitGuard();
  protected readonly cases = signal<readonly ReviewQueueCase[]>([]);
  protected readonly selected = signal<ReviewQueueCase | null>(null);
  protected readonly statusHistory =
    signal<readonly OrganizationStatusHistoryEntry[]>([]);
  protected readonly nextCursor = signal<string | null>(null);
  protected readonly organizationStatus = signal<string | null>(null);
  protected readonly confirming = signal<"approve" | null>(null);
  protected readonly error = signal<ApiError | null>(null);
  protected readonly loading = signal(false);
  protected readonly loaded = signal(false);
  protected readonly saved = signal(false);
  private controller = new AbortController();
  private epoch = 0;
  private intent: { readonly key: string; readonly submission: Submission } | null =
    null;

  constructor() {
    const clear = () => this.clear();
    registerSessionScoped("organization.review-queue", clear);
    inject(DestroyRef).onDestroy(clear);
    void this.load();
  }

  private clear(): void {
    this.epoch++;
    this.controller.abort();
    this.controller = new AbortController();
    this.cases.set([]);
    this.selected.set(null);
    this.statusHistory.set([]);
    this.nextCursor.set(null);
    this.organizationStatus.set(null);
    this.confirming.set(null);
    this.error.set(null);
    this.loading.set(false);
    this.loaded.set(false);
    this.saved.set(false);
    this.intent = null;
  }

  protected async load(cursor: string | null = null): Promise<void> {
    const epoch = this.epoch;
    this.loading.set(true);
    this.error.set(null);
    try {
      const page = await this.api.reviewQueue(cursor, this.controller.signal);
      if (epoch !== this.epoch) return;
      this.cases.update((items) =>
        cursor === null ? page.items : [...items, ...page.items],
      );
      this.nextCursor.set(page.nextCursor);
      this.loaded.set(true);
    } catch (caught) {
      if (epoch === this.epoch) this.error.set(apiError(caught));
    } finally {
      if (epoch === this.epoch) this.loading.set(false);
    }
  }

  protected async select(item: ReviewQueueCase): Promise<void> {
    this.selected.set(item);
    this.statusHistory.set([]);
    this.organizationStatus.set(null);
    this.confirming.set(null);
    this.error.set(null);
    const epoch = this.epoch;
    try {
      const history = await this.api.statusHistory(
        item.organizationId,
        this.controller.signal,
      );
      if (epoch === this.epoch && this.selected()?.id === item.id) {
        this.statusHistory.set(history);
        this.organizationStatus.set(history.at(-1)?.toStatus ?? null);
      }
    } catch (caught) {
      if (epoch === this.epoch) this.error.set(apiError(caught));
    }
  }

  private async mutate<T>(
    key: unknown,
    action: (submission: Submission, signal: AbortSignal) => Promise<T>,
    complete: (result: T) => Promise<void> | void,
  ): Promise<void> {
    await this.guard.run(async () => {
      const epoch = this.epoch;
      const identity = JSON.stringify(key);
      if (this.intent?.key !== identity) {
        this.intent = { key: identity, submission: createSubmission() };
      }
      const intent = this.intent;
      if (intent === null) throw new Error("Missing review submission");
      this.error.set(null);
      this.saved.set(false);
      try {
        const result = await action(intent.submission, this.controller.signal);
        if (epoch !== this.epoch) return;
        await complete(result);
        if (epoch !== this.epoch) return;
        this.intent = null;
        this.saved.set(true);
      } catch (caught) {
        if (epoch === this.epoch) this.error.set(apiError(caught));
      }
    });
  }

  protected async review(
    action: "start-review" | "approve" | "reject",
    caseId: string,
    rawReason: string | null = null,
  ): Promise<void> {
    const selected = this.selected();
    const reason = rawReason?.trim() ?? null;
    if (
      selected === null ||
      selected.id !== caseId ||
      (action === "reject" && (reason === null || reason.length > 500))
    ) {
      return;
    }
    await this.mutate(
      ["verification-review", caseId, action, reason],
      (submission, signal) =>
        this.api.reviewAction(caseId, action, reason, submission, signal),
      async (result) => {
        this.cases.update((items) =>
          items.map((item) =>
            item.id === caseId
              ? { ...item, status: result.status }
              : item,
          ),
        );
        this.selected.update((item) =>
          item?.id === caseId ? { ...item, status: result.status } : item,
        );
        this.organizationStatus.set(result.organizationStatus);
        this.confirming.set(null);
        await this.load();
        await this.refreshHistory(result.organizationId);
      },
    );
  }

  protected async manageStatus(
    organizationId: string,
    action: "suspend" | "reactivate",
    rawReason: string,
  ): Promise<void> {
    const reason = rawReason.trim();
    if (
      this.selected()?.organizationId !== organizationId ||
      reason.length === 0 ||
      reason.length > 500
    ) {
      return;
    }
    await this.mutate(
      ["organization-status", organizationId, action, reason],
      (submission, signal) =>
        this.api.manageStatus(
          organizationId,
          action,
          reason,
          submission,
          signal,
        ),
      async (result) => {
        this.organizationStatus.set(result.status);
        await this.refreshHistory(organizationId);
      },
    );
  }

  private async refreshHistory(organizationId: string): Promise<void> {
    const epoch = this.epoch;
    try {
      const history = await this.api.statusHistory(
        organizationId,
        this.controller.signal,
      );
      if (
        epoch === this.epoch &&
        this.selected()?.organizationId === organizationId
      ) {
        this.statusHistory.set(history);
        this.organizationStatus.set(history.at(-1)?.toStatus ?? null);
      }
    } catch (caught) {
      if (epoch === this.epoch) this.error.set(apiError(caught));
    }
  }
}

export const organizationReviewGuard = roleGuard("PLATFORM_ADMIN");
export const organizationVerificationGuard = roleGuard([
  "DONOR_ADMIN",
  "NGO_ADMIN",
  "DELIVERY_ADMIN",
]);

// i18n-used: organization.caseStatusDRAFT, organization.caseStatusSUBMITTED, organization.caseStatusIN_REVIEW, organization.caseStatusAPPROVED, organization.caseStatusREJECTED
