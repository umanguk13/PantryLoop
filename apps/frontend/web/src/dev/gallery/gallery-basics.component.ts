import { ChangeDetectionStrategy, Component } from "@angular/core";
import { ButtonComponent, CardComponent } from "@pantryloop/frontend/shared/ui";

/** Buttons and cards in every variant and state. Development only. */
@Component({
  selector: "pl-dev-gallery-basics",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ButtonComponent, CardComponent],
  template: `
    <section class="gallery-section" aria-labelledby="gallery-buttons-title">
      <h2 id="gallery-buttons-title">Button (pl-button)</h2>
      <div class="gallery-row">
        <pl-button variant="primary">Primary</pl-button>
        <pl-button variant="secondary">Secondary</pl-button>
        <pl-button variant="text">Text</pl-button>
      </div>
      <div class="gallery-row">
        <pl-button variant="primary" [disabled]="true"
          >Primary disabled</pl-button
        >
        <pl-button variant="secondary" [disabled]="true"
          >Secondary disabled</pl-button
        >
        <pl-button variant="text" [disabled]="true">Text disabled</pl-button>
      </div>
    </section>

    <section class="gallery-section" aria-labelledby="gallery-cards-title">
      <h2 id="gallery-cards-title">Card (pl-card)</h2>
      <div class="gallery-row">
        <pl-card><p class="gallery-copy">Default card</p></pl-card>
        <pl-card [elevated]="true"
          ><p class="gallery-copy">Elevated card</p></pl-card
        >
      </div>
    </section>
  `,
  styles: `
    .gallery-section {
      display: grid;
      gap: var(--pl-space-3);
    }
    .gallery-row {
      display: flex;
      flex-wrap: wrap;
      gap: var(--pl-space-3);
      align-items: flex-start;
    }
    .gallery-row > pl-card {
      min-inline-size: 12rem;
    }
    .gallery-copy {
      margin: 0;
    }
  `,
})
export class GalleryBasicsComponent {}
