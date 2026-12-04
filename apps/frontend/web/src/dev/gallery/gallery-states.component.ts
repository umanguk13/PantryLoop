import { ChangeDetectionStrategy, Component } from "@angular/core";
import {
  EmptyStateComponent,
  ErrorStateComponent,
  ForbiddenStateComponent,
  LoadingStateComponent,
  OfflineStateComponent,
  type StateVariant,
} from "@pantryloop/frontend/shared/ui";
import { SAMPLE_ERRORS } from "./gallery-samples.ts";

/** Loading, empty, error, offline and forbidden states in the card, list and page variants. */
@Component({
  selector: "pl-dev-gallery-states",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    LoadingStateComponent,
    EmptyStateComponent,
    ErrorStateComponent,
    OfflineStateComponent,
    ForbiddenStateComponent,
  ],
  template: `
    @for (variant of variants; track variant) {
      <section
        class="gallery-section"
        [attr.aria-labelledby]="'gallery-states-' + variant"
      >
        <h2 [id]="'gallery-states-' + variant">
          State components, {{ variant }} variant
        </h2>
        <div class="gallery-grid">
          <pl-loading-state
            [variant]="variant"
            [delayMs]="0"
            class="gallery-cell"
          />
          <pl-empty-state
            [variant]="variant"
            [headingLevel]="3"
            [titleKey]="'gallery.empty.title.' + variant"
            descriptionKey="gallery.empty.description"
            class="gallery-cell"
          />
          @for (error of errors; track error.kind) {
            <pl-error-state
              [variant]="variant"
              [headingLevel]="3"
              [error]="error"
              class="gallery-cell"
            />
          }
          <pl-offline-state
            [variant]="variant"
            [headingLevel]="3"
            [showRetry]="true"
            class="gallery-cell"
          />
          <pl-forbidden-state
            [variant]="variant"
            [headingLevel]="3"
            class="gallery-cell"
          />
        </div>
      </section>
    }
  `,
  styles: `
    .gallery-section {
      display: grid;
      gap: var(--pl-space-3);
    }
    .gallery-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(16rem, 1fr));
      gap: var(--pl-space-3);
    }
    /* The page variant is 50vh tall by design; the gallery keeps it from filling the screen. */
    .gallery-cell {
      min-inline-size: 0;
    }
  `,
})
export class GalleryStatesComponent {
  protected readonly variants: readonly StateVariant[] = [
    "card",
    "list",
    "page",
  ];
  protected readonly errors = SAMPLE_ERRORS;
}
