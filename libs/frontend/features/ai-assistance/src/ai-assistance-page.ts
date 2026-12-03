import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  inject,
  signal,
} from "@angular/core";
import { RouterLink } from "@angular/router";
import { TranslocoPipe } from "@jsverse/transloco";
import { registerSessionScoped } from "@pantryloop/frontend/core/auth";
import {
  API_CLIENT,
  createSubmission,
  idempotencyExempt,
  normalizeNonEnvelopeFailure,
  type Submission,
} from "@pantryloop/frontend/core/api";
import { SubmitGuard } from "@pantryloop/frontend/shared/forms";
import { isApiError, type ApiError } from "@pantryloop/frontend/shared/models";
import { z } from "zod";

const uncertaintySchema = z.enum([
  "none",
  "low_confidence",
  "unknown_item",
  "no_suggestion",
  "provider_unavailable",
]);
const suggestedItemSchema = z.object({
  name: z.string().min(1).max(120),
  category_hint: z.string().max(60).nullable(),
  confidence: z.number().min(0).max(1),
  uncertainty: uncertaintySchema,
}).strict();
const descriptionSuggestionSchema = z.object({
  description: z.string().max(1000),
  confidence: z.number().min(0).max(1),
  uncertainty: uncertaintySchema,
  is_suggestion_only: z.literal(true),
}).strict();
const structuredSuggestionSchema = z.object({
  name_suggestion: suggestedItemSchema.nullable(),
  description_suggestion: descriptionSuggestionSchema.nullable(),
  overall_confidence: z.number().min(0).max(1),
  uncertainty: uncertaintySchema,
  provider: z.string().min(1).max(40),
  is_suggestion_only: z.literal(true),
}).strict();
const listingSuggestionSchema = z.object({
  items: z.array(suggestedItemSchema).max(20),
  overall_confidence: z.number().min(0).max(1),
  uncertainty: uncertaintySchema,
  provider: z.string().min(1).max(40),
  is_suggestion_only: z.literal(true),
}).strict();
const analysisSchema = z.object({
  analysis_id: z.string().min(1).max(64),
  model_metadata: z.object({
    provider: z.string().min(1).max(40),
    model: z.string().min(1).max(80),
    model_version: z.string().min(1).max(40),
  }).strict(),
  usage_metadata: z.object({
    input_units: z.number().int().nonnegative(),
    output_units: z.number().int().nonnegative(),
    estimated_cost: z.number().nonnegative(),
    cost_currency: z.string().length(3),
  }).strict().nullable(),
  result: z.union([
    structuredSuggestionSchema,
    listingSuggestionSchema,
    descriptionSuggestionSchema,
  ]),
}).strict();
const confirmationSchema = z.object({
  analysis_id: z.string(),
  decision: z.enum(["accepted", "edited_then_accepted", "rejected"]),
  edited_fields: z.array(z.string()),
  confirmed_by_user_id: z.string(),
  confirmed_at: z.iso.datetime({ offset: true }),
}).strict();
type Analysis = z.infer<typeof analysisSchema>;

@Component({
  standalone: true,
  imports: [TranslocoPipe, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2>{{ "ai-assistance.title" | transloco }}</h2>
    <p role="note">{{ "ai-assistance.suggestionDisclaimer" | transloco }}</p>
    <section>
      <h3>{{ "ai-assistance.imageAnalysis" | transloco }}</h3>
      <p>{{ "ai-assistance.imageUnavailable" | transloco }}</p>
      <input type="file" accept="image/*" disabled aria-describedby="ai-image-help" />
      <p id="ai-image-help">{{ "ai-assistance.imageReferenceRequirement" | transloco }}</p>
    </section>
    <form (submit)="$event.preventDefault(); analyze()">
      <label for="ai-description">{{ "ai-assistance.descriptionInput" | transloco }}</label>
      <textarea #description id="ai-description" maxlength="500" required [value]="descriptionText()" (input)="descriptionText.set(description.value)"></textarea>
      <p>{{ "ai-assistance.manualFallback" | transloco }}</p>
      <a routerLink="/donations">{{ "ai-assistance.openDonations" | transloco }}</a>
      <button type="submit" [disabled]="guard.pending() || descriptionText().trim().length === 0">
        {{ guard.pending() ? ("ai-assistance.processing" | transloco) : ("ai-assistance.analyze" | transloco) }}
      </button>
    </form>

    @if (error(); as currentError) {
      <div role="alert">
        <p>{{ currentError.i18nKey | transloco }} <code>{{ currentError.code }}</code></p>
        @if (currentError.correlationId) { <p>{{ "ui.state.error.supportReference" | transloco }}: {{ currentError.correlationId }}</p> }
        <p>{{ "ai-assistance.manualFallback" | transloco }}</p>
        <button type="button" [disabled]="guard.pending()" (click)="retry()">{{ "ui.state.retry" | transloco }}</button>
      </div>
    }
    @if (confirmationSaved()) { <p role="status">{{ "ai-assistance.confirmed" | transloco }}</p> }
    @if (analysis(); as result) {
      <section aria-labelledby="ai-result-heading">
        <h3 id="ai-result-heading">{{ "ai-assistance.result" | transloco }}</h3>
        <p>{{ "ai-assistance.suggestionDisclaimer" | transloco }}</p>
        <p>{{ "ai-assistance.confidence" | transloco }}: {{ overallConfidence() }}</p>
        <p>{{ "ai-assistance.uncertainty" | transloco }}: {{ overallUncertainty() }}</p>
        <p>{{ "ai-assistance.provider" | transloco }}: {{ result.model_metadata.provider }}</p>
        @if (overallUncertainty() === "provider_unavailable") {
          <p role="status">{{ "ai-assistance.providerUnavailable" | transloco }}</p>
        }
        @if (nameSuggestion(); as nameSuggestion) {
          <label for="ai-name">{{ "ai-assistance.suggestedName" | transloco }}</label>
          <input #name id="ai-name" maxlength="120" [value]="nameSuggestion.name" (input)="editedName.set(name.value)" />
          <label for="ai-category">{{ "ai-assistance.category" | transloco }}</label>
          <input #category id="ai-category" maxlength="60" [value]="nameSuggestion.category_hint ?? ''" (input)="editedCategory.set(category.value)" />
          <p>{{ "ai-assistance.itemConfidence" | transloco }}: {{ nameSuggestion.confidence }} · {{ nameSuggestion.uncertainty }}</p>
        }
        @for (item of listingItems(); track $index) {
            <article>
              <h4>{{ item.name }}</h4>
              @if (item.category_hint) { <p>{{ "ai-assistance.category" | transloco }}: {{ item.category_hint }}</p> }
              <p>{{ "ai-assistance.itemConfidence" | transloco }}: {{ item.confidence }} · {{ item.uncertainty }}</p>
            </article>
        }
        @if (descriptionSuggestion(); as suggestion) {
          <label for="ai-description-suggestion">{{ "ai-assistance.suggestedDescription" | transloco }}</label>
          <textarea #suggestedDescription id="ai-description-suggestion" maxlength="1000" [value]="suggestion.description" (input)="editedDescription.set(suggestedDescription.value)"></textarea>
          <p>{{ "ai-assistance.itemConfidence" | transloco }}: {{ suggestion.confidence }} · {{ suggestion.uncertainty }}</p>
        }
        <button type="button" [disabled]="guard.pending() || confirmationSaved()" (click)="confirm('accepted')">{{ "ai-assistance.accept" | transloco }}</button>
        <button type="button" [disabled]="guard.pending() || confirmationSaved()" (click)="confirm('rejected')">{{ "ai-assistance.reject" | transloco }}</button>
        <a routerLink="/donations">{{ "ai-assistance.openDonations" | transloco }}</a>
      </section>
    }
  `,
})
export class AiAssistancePage {
  private readonly client = inject(API_CLIENT);
  private controller = new AbortController();
  private sequence = 0;
  private intent: { key: string; submission: Submission } | null = null;
  readonly guard = new SubmitGuard();
  readonly descriptionText = signal("");
  readonly editedName = signal("");
  readonly editedCategory = signal("");
  readonly editedDescription = signal("");
  readonly analysis = signal<Analysis | null>(null);
  readonly nameSuggestion = signal<z.infer<typeof suggestedItemSchema> | null>(null);
  readonly descriptionSuggestion = signal<z.infer<typeof descriptionSuggestionSchema> | null>(null);
  readonly listingItems = signal<readonly z.infer<typeof suggestedItemSchema>[]>([]);
  readonly overallConfidence = signal<number | null>(null);
  readonly overallUncertainty = signal<z.infer<typeof uncertaintySchema> | null>(null);
  readonly error = signal<ApiError | null>(null);
  readonly confirmationSaved = signal(false);
  constructor() {
    registerSessionScoped("ai-assistance.workspace", () => this.clear());
    inject(DestroyRef).onDestroy(() => this.clear());
  }
  async analyze(): Promise<void> {
    const description = this.descriptionText().trim();
    if (!description || description.length > 500) return;
    await this.guard.run(async () => {
      const key = description;
      if (this.intent?.key !== key) this.intent = { key, submission: createSubmission() };
      const sequence = ++this.sequence;
      this.error.set(null);
      this.confirmationSaved.set(false);
      try {
        const response = await this.client.post(
          "/ai/suggest-listing",
          { description },
          this.intent.submission,
          { signal: this.controller.signal },
        );
        const parsed = analysisSchema.safeParse(response.body);
        if (!parsed.success) throw normalizeNonEnvelopeFailure({ kind: "contract", status: response.status, correlationIdHeader: response.correlationId });
        if (sequence !== this.sequence) return;
        this.analysis.set(parsed.data);
        const result = parsed.data.result;
        this.nameSuggestion.set(
          "name_suggestion" in result ? result.name_suggestion : null,
        );
        this.descriptionSuggestion.set(
          "description_suggestion" in result
            ? result.description_suggestion
            : null,
        );
        this.listingItems.set("items" in result ? result.items : []);
        this.overallConfidence.set(
          "overall_confidence" in result
            ? result.overall_confidence
            : result.confidence,
        );
        this.overallUncertainty.set(result.uncertainty);
        this.editedName.set(
          "name_suggestion" in parsed.data.result && parsed.data.result.name_suggestion
            ? parsed.data.result.name_suggestion.name
            : "",
        );
        this.editedCategory.set(
          "name_suggestion" in parsed.data.result && parsed.data.result.name_suggestion?.category_hint
            ? parsed.data.result.name_suggestion.category_hint
            : "",
        );
        this.editedDescription.set(
          "description_suggestion" in parsed.data.result && parsed.data.result.description_suggestion
            ? parsed.data.result.description_suggestion.description
            : "",
        );
        this.intent = null;
      } catch (caught) {
        if (sequence === this.sequence) this.fail(caught);
      }
    });
  }
  async retry(): Promise<void> {
    await this.analyze();
  }
  async confirm(decision: "accepted" | "rejected"): Promise<void> {
    const analysis = this.analysis();
    if (!analysis) return;
    await this.guard.run(async () => {
      this.error.set(null);
      try {
        const editedFields = this.editedFields();
        const confirmationDecision =
          decision === "rejected"
            ? "rejected"
            : editedFields.length > 0
              ? "edited_then_accepted"
              : "accepted";
        const response = await this.client.post(
          `/ai/analyses/${encodeURIComponent(analysis.analysis_id)}/confirmation`,
          {
            decision: confirmationDecision,
            ...(confirmationDecision === "edited_then_accepted" ? { edited_fields: editedFields } : {}),
          },
          idempotencyExempt("The confirmation API has no idempotency-key contract; local submit guard prevents duplicate clicks."),
          { signal: this.controller.signal },
        );
        const parsed = confirmationSchema.safeParse(response.body);
        if (!parsed.success) throw normalizeNonEnvelopeFailure({ kind: "contract", status: response.status, correlationIdHeader: response.correlationId });
        this.confirmationSaved.set(true);
      } catch (caught) {
        this.fail(caught);
      }
    });
  }
  private editedFields(): string[] {
    const fields: string[] = [];
    if (
      this.nameSuggestion() &&
      this.editedName().trim() !== this.nameSuggestion()?.name
    ) fields.push("name_suggestion");
    if (
      this.nameSuggestion() &&
      this.editedCategory().trim() !== (this.nameSuggestion()?.category_hint ?? "")
    ) fields.push("category_hint");
    if (
      this.descriptionSuggestion() &&
      this.editedDescription().trim() !== this.descriptionSuggestion()?.description
    ) fields.push("description_suggestion");
    return fields.sort();
  }
  private fail(caught: unknown): void {
    this.error.set(isApiError(caught) ? caught : normalizeNonEnvelopeFailure({ kind: "contract" }));
  }
  private clear(): void {
    this.sequence++;
    this.controller.abort();
    this.controller = new AbortController();
    this.descriptionText.set("");
    this.editedName.set("");
    this.editedCategory.set("");
    this.editedDescription.set("");
    this.analysis.set(null);
    this.nameSuggestion.set(null);
    this.descriptionSuggestion.set(null);
    this.listingItems.set([]);
    this.overallConfidence.set(null);
    this.overallUncertainty.set(null);
    this.error.set(null);
    this.confirmationSaved.set(false);
    this.intent = null;
  }
}
