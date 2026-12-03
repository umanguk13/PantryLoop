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
import { API_CLIENT, normalizeNonEnvelopeFailure } from "@pantryloop/frontend/core/api";
import { isApiError, type ApiError } from "@pantryloop/frontend/shared/models";
import { z } from "zod";

// i18n-used: marketplace.geoConflict, marketplace.geoRequired, marketplace.pickupPair, marketplace.pickupInvalid
const listingSchema = z.object({
  donationId: z.uuid(),
  categoryCode: z.string(),
  quantity: z.number(),
  unit: z.string(),
  collectionDeadline: z.iso.datetime({ offset: true }),
  pickupWindow: z.object({
    from: z.iso.datetime({ offset: true }),
    to: z.iso.datetime({ offset: true }),
  }),
  handlingStorageTags: z.array(z.string()),
  approxLocation: z.object({
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
  }),
});
const pageSchema = z.object({
  items: z.array(listingSchema),
  nextCursor: z.string().nullable(),
});
const eligibilitySchema = z.object({
  status: z.enum(["ELIGIBLE", "INELIGIBLE"]),
  failedChecks: z.array(z.string()),
  reasons: z.array(z.object({ code: z.string(), text: z.string() })),
});
const scoreSchema = z.object({
  score: z.number().int().min(0).max(100),
  policyVersionId: z.uuid(),
  explanation: z.array(
    z.object({
      factor: z.string(),
      contribution: z.number(),
      description: z.string(),
    }),
  ),
});
const detailSchema = z.object({
  listing: listingSchema,
  eligibility: eligibilitySchema,
  score: scoreSchema.optional(),
  policyVersionId: z.uuid(),
});
const recommendationsSchema = z.object({
  type: z.literal("RECOMMENDATION"),
  isReservation: z.literal(false),
  policyVersionId: z.uuid(),
  refreshLag: z.object({ maxMilliseconds: z.number().int().nullable() }),
  candidatesTruncated: z.boolean(),
  nextCursor: z.string().nullable(),
  items: z.array(
    z.object({
      rank: z.number().int().positive(),
      listing: listingSchema,
      score: scoreSchema,
    }),
  ),
});

type Listing = z.infer<typeof listingSchema>;
type Detail = z.infer<typeof detailSchema>;
type Filters = Readonly<Record<string, string | number | boolean>>;

@Component({
  standalone: true,
  imports: [TranslocoPipe, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2>{{ "marketplace.title" | transloco }}</h2>
    <p>{{ "marketplace.availableOnly" | transloco }}</p>
    <form (submit)="$event.preventDefault(); search()">
      <label for="marketplace-text">{{ "marketplace.search" | transloco }}</label>
      <input #text id="marketplace-text" type="search" [value]="searchText()" (input)="searchText.set(text.value)" />
      <p>{{ "marketplace.searchScope" | transloco }}</p>
      <label for="marketplace-categories">{{ "marketplace.categories" | transloco }}</label>
      <input #categories id="marketplace-categories" [value]="categoryFilter()" (input)="categoryFilter.set(categories.value)" />
      <label for="marketplace-area">
        <input #serviceAreas id="marketplace-area" type="checkbox" [checked]="withinServiceAreas()" (change)="withinServiceAreas.set(serviceAreas.checked)" />
        {{ "marketplace.serviceArea" | transloco }}
      </label>
      <fieldset>
        <legend>{{ "marketplace.radiusSearch" | transloco }}</legend>
        <label for="marketplace-lat">{{ "marketplace.latitude" | transloco }}</label>
        <input #latitude id="marketplace-lat" type="number" min="-90" max="90" step="any" [value]="centerLat()" (input)="centerLat.set(latitude.value)" />
        <label for="marketplace-lng">{{ "marketplace.longitude" | transloco }}</label>
        <input #longitude id="marketplace-lng" type="number" min="-180" max="180" step="any" [value]="centerLng()" (input)="centerLng.set(longitude.value)" />
        <label for="marketplace-radius">{{ "marketplace.radiusMeters" | transloco }}</label>
        <input #radius id="marketplace-radius" type="number" min="1" [value]="radiusMeters()" (input)="radiusMeters.set(radius.value)" />
      </fieldset>
      <fieldset>
        <legend>{{ "marketplace.pickupWindow" | transloco }}</legend>
        <label for="marketplace-from">{{ "marketplace.from" | transloco }}</label>
        <input #pickupFrom id="marketplace-from" type="datetime-local" [value]="pickupFromValue()" (input)="pickupFromValue.set(pickupFrom.value)" />
        <label for="marketplace-to">{{ "marketplace.to" | transloco }}</label>
        <input #pickupTo id="marketplace-to" type="datetime-local" [value]="pickupToValue()" (input)="pickupToValue.set(pickupTo.value)" />
      </fieldset>
      @if (filterError()) {
        <p role="alert">{{ filterError() | transloco }}</p>
      }
      <button type="submit" [disabled]="loading()">{{ "marketplace.applyFilters" | transloco }}</button>
      <button type="button" [disabled]="loading()" (click)="loadRecommendations()">{{ "marketplace.recommendations" | transloco }}</button>
    </form>

    @if (loading()) { <p role="status">{{ "ui.state.loading.label" | transloco }}</p> }
    @if (error(); as currentError) {
      <div role="alert">
        <p>{{ currentError.i18nKey | transloco }} <code>{{ currentError.code }}</code></p>
        @if (currentError.correlationId) {
          <p>{{ "ui.state.error.supportReference" | transloco }}: {{ currentError.correlationId }}</p>
        }
        <button type="button" [disabled]="loading()" (click)="retry()">{{ "ui.state.retry" | transloco }}</button>
      </div>
    }

    @if (recommendationMode()) {
      <h3>{{ "marketplace.recommendations" | transloco }}</h3>
      @if (recommendations(); as page) {
        @if (page.candidatesTruncated) { <p>{{ "marketplace.truncated" | transloco }}</p> }
        @for (item of page.items; track item.listing.donationId) {
          <article>
            <h4>{{ item.listing.categoryCode }} — {{ item.listing.quantity }} {{ item.listing.unit }}</h4>
            <p>{{ "marketplace.rank" | transloco }} {{ item.rank }} · {{ "marketplace.score" | transloco }} {{ item.score.score }}</p>
            <button type="button" (click)="open(item.listing)">{{ "marketplace.details" | transloco }}</button>
          </article>
        } @empty {
          <p>{{ "marketplace.empty" | transloco }}</p>
        }
        @if (page.nextCursor) {
          <button type="button" [disabled]="loading()" (click)="loadRecommendations(page.nextCursor)">{{ "marketplace.next" | transloco }}</button>
        }
      }
    } @else {
      <h3>{{ "marketplace.results" | transloco }}</h3>
      @for (item of visibleItems(); track item.donationId) {
        <article>
          <h4>{{ item.categoryCode }} — {{ item.quantity }} {{ item.unit }}</h4>
          <p>{{ "marketplace.deadline" | transloco }}: {{ item.collectionDeadline }}</p>
          <p>{{ "marketplace.tags" | transloco }}: {{ item.handlingStorageTags.join(", ") || "—" }}</p>
          <button type="button" (click)="open(item)">{{ "marketplace.details" | transloco }}</button>
        </article>
      } @empty {
        <p>{{ "marketplace.empty" | transloco }}</p>
      }
      @if (nextCursor()) {
        <button type="button" [disabled]="loading()" (click)="search(nextCursor())">{{ "marketplace.next" | transloco }}</button>
      }
    }

    @if (detail(); as selected) {
      <section aria-labelledby="marketplace-detail-title">
        <h3 id="marketplace-detail-title">{{ "marketplace.detailTitle" | transloco }}</h3>
        <p>{{ selected.listing.categoryCode }} — {{ selected.listing.quantity }} {{ selected.listing.unit }}</p>
        <p>{{ "marketplace.locationApprox" | transloco }}: {{ selected.listing.approxLocation.lat }}, {{ selected.listing.approxLocation.lng }}</p>
        <p>{{ "marketplace.pickupWindow" | transloco }}: {{ selected.listing.pickupWindow.from }} – {{ selected.listing.pickupWindow.to }}</p>
        <p>{{ "marketplace.eligibility" | transloco }}: {{ selected.eligibility.status }}</p>
        @for (reason of selected.eligibility.reasons; track reason.code) { <p>{{ reason.text }}</p> }
        @if (selected.score; as score) {
          <p>{{ "marketplace.score" | transloco }}: {{ score.score }}</p>
          @for (explanation of score.explanation; track explanation.factor) { <p>{{ explanation.description }}</p> }
        }
        @if (selected.eligibility.status === "ELIGIBLE") {
          <a [routerLink]="['/reservations']" [queryParams]="{ donationId: selected.listing.donationId }">{{ "marketplace.reserve" | transloco }}</a>
        }
        <button type="button" (click)="detail.set(null)">{{ "ui.action.close" | transloco }}</button>
      </section>
    }
  `,
})
export class MarketplacePage {
  private readonly client = inject(API_CLIENT);
  private controller = new AbortController();
  private sequence = 0;
  readonly items = signal<readonly Listing[]>([]);
  readonly nextCursor = signal<string | null>(null);
  readonly recommendations = signal<z.infer<typeof recommendationsSchema> | null>(null);
  readonly detail = signal<Detail | null>(null);
  readonly loading = signal(false);
  readonly error = signal<ApiError | null>(null);
  readonly recommendationMode = signal(false);
  readonly searchText = signal("");
  readonly categoryFilter = signal("");
  readonly withinServiceAreas = signal(false);
  readonly centerLat = signal("");
  readonly centerLng = signal("");
  readonly radiusMeters = signal("");
  readonly pickupFromValue = signal("");
  readonly pickupToValue = signal("");
  readonly filterError = signal<string | null>(null);
  constructor() {
    registerSessionScoped("marketplace.workspace", () => this.clear());
    inject(DestroyRef).onDestroy(() => this.clear());
    void this.search();
  }
  visibleItems(): readonly Listing[] {
    const term = this.searchText().trim().toLocaleLowerCase();
    return this.items().filter(
      (item) =>
        term === "" ||
        item.categoryCode.toLocaleLowerCase().includes(term) ||
        item.handlingStorageTags.some((tag) => tag.toLocaleLowerCase().includes(term)),
    );
  }
  async search(cursor?: string | null): Promise<void> {
    const filters = this.readFilters();
    if (filters === null) return;
    this.recommendationMode.set(false);
    this.recommendations.set(null);
    await this.run(async (sequence) => {
      const response = await this.client.get("/marketplace", {
        query: { ...filters, limit: 20, ...(cursor ? { cursor } : {}) },
        signal: this.controller.signal,
      });
      const parsed = pageSchema.safeParse(response.body);
      if (!parsed.success) throw normalizeNonEnvelopeFailure({ kind: "contract", status: response.status, correlationIdHeader: response.correlationId });
      if (sequence !== this.sequence) return;
      this.items.set(cursor ? [...this.items(), ...parsed.data.items] : parsed.data.items);
      this.nextCursor.set(parsed.data.nextCursor);
    });
  }
  async loadRecommendations(cursor?: string | null): Promise<void> {
    this.recommendationMode.set(true);
    await this.run(async (sequence) => {
      const response = await this.client.get("/matches/for-ngo", {
        query: { limit: 20, ...(cursor ? { cursor } : {}) },
        signal: this.controller.signal,
      });
      const parsed = recommendationsSchema.safeParse(response.body);
      if (!parsed.success) throw normalizeNonEnvelopeFailure({ kind: "contract", status: response.status, correlationIdHeader: response.correlationId });
      if (sequence === this.sequence) this.recommendations.set(cursor ? { ...parsed.data, items: [...(this.recommendations()?.items ?? []), ...parsed.data.items] } : parsed.data);
    });
  }
  async open(listing: Listing): Promise<void> {
    await this.run(async (sequence) => {
      const response = await this.client.get(`/marketplace/${encodeURIComponent(listing.donationId)}`, { signal: this.controller.signal });
      const parsed = detailSchema.safeParse(response.body);
      if (!parsed.success) throw normalizeNonEnvelopeFailure({ kind: "contract", status: response.status, correlationIdHeader: response.correlationId });
      if (sequence === this.sequence) this.detail.set(parsed.data);
    });
  }
  async retry(): Promise<void> {
    if (this.recommendationMode()) await this.loadRecommendations();
    else await this.search();
  }
  private readFilters(): Filters | null {
    this.filterError.set(null);
    const filters: Record<string, string | number | boolean> = {};
    const categories = this.categoryFilter().split(",").map((value) => value.trim()).filter(Boolean);
    if (categories.length) filters["categoryCodes"] = categories.join(",");
    const lat = this.centerLat().trim();
    const lng = this.centerLng().trim();
    const radius = this.radiusMeters().trim();
    if (this.withinServiceAreas() && (lat || lng || radius)) {
      this.filterError.set("marketplace.geoConflict");
      return null;
    }
    if (this.withinServiceAreas()) filters["withinMyServiceAreas"] = true;
    else if (lat || lng || radius) {
      if (!lat || !lng || !radius || ![Number(lat), Number(lng), Number(radius)].every(Number.isFinite) || Number(lat) < -90 || Number(lat) > 90 || Number(lng) < -180 || Number(lng) > 180 || Number(radius) <= 0) {
        this.filterError.set("marketplace.geoRequired");
        return null;
      }
      filters["centerLat"] = Number(lat);
      filters["centerLng"] = Number(lng);
      filters["radiusMeters"] = Number(radius);
    }
    const from = this.pickupFromValue().trim();
    const to = this.pickupToValue().trim();
    if ((from === "") !== (to === "")) {
      this.filterError.set("marketplace.pickupPair");
      return null;
    }
    if (from && to) {
      const fromDate = new Date(from);
      const toDate = new Date(to);
      if (Number.isNaN(fromDate.getTime()) || Number.isNaN(toDate.getTime()) || fromDate > toDate) {
        this.filterError.set("marketplace.pickupInvalid");
        return null;
      }
      filters["pickupFrom"] = fromDate.toISOString();
      filters["pickupTo"] = toDate.toISOString();
    }
    return filters;
  }
  private async run(request: (sequence: number) => Promise<void>): Promise<void> {
    const sequence = ++this.sequence;
    this.error.set(null);
    this.loading.set(true);
    try {
      await request(sequence);
    } catch (caught) {
      if (sequence === this.sequence) {
        this.error.set(isApiError(caught) ? caught : normalizeNonEnvelopeFailure({ kind: "contract" }));
      }
    } finally {
      if (sequence === this.sequence) this.loading.set(false);
    }
  }
  private clear(): void {
    this.sequence++;
    this.controller.abort();
    this.controller = new AbortController();
    this.items.set([]);
    this.nextCursor.set(null);
    this.recommendations.set(null);
    this.detail.set(null);
    this.error.set(null);
    this.loading.set(false);
    this.recommendationMode.set(false);
  }
}
