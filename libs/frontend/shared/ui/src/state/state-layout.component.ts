import { ChangeDetectionStrategy, Component, Input } from "@angular/core";

/** Where a state component is placed. Controls spacing and alignment only. */
export type StateVariant = "card" | "list" | "page";

let nextId = 0;

/**
 * Internal presentational layout shared by every state component.
 * Title and description arrive already translated. Actions are projected.
 */
@Component({
  selector: "pl-state-layout",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      class="pl-state"
      [attr.data-variant]="variant"
      [attr.role]="regionRole"
      [attr.aria-labelledby]="titleId"
      [attr.aria-describedby]="description ? descriptionId : null"
      [attr.aria-busy]="busy ? 'true' : null"
    >
      <div class="pl-state__media"><ng-content select="[plStateMedia]" /></div>
      <p
        class="pl-state__title"
        role="heading"
        [attr.aria-level]="headingLevel"
        [id]="titleId"
      >
        {{ title }}
      </p>
      @if (description) {
        <p class="pl-state__description" [id]="descriptionId">
          {{ description }}
        </p>
      }
      <div class="pl-state__actions"><ng-content /></div>
    </div>
  `,
  styles: `
    :host {
      display: block;
    }
    .pl-state {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: var(--pl-space-3);
      box-sizing: border-box;
      padding: var(--pl-space-5);
      text-align: center;
      color: var(--pl-color-text);
      font-family: var(--pl-font-family-base);
      line-height: var(--pl-line-height-base);
    }
    .pl-state[data-variant="card"] {
      padding: var(--pl-space-4);
      border: 1px solid var(--pl-color-border-subtle);
      border-radius: var(--pl-radius-lg);
      background: var(--pl-color-surface);
    }
    .pl-state[data-variant="list"] {
      flex-direction: row;
      flex-wrap: wrap;
      justify-content: flex-start;
      padding: var(--pl-space-3) var(--pl-space-4);
      text-align: start;
      border-block-end: 1px solid var(--pl-color-border-subtle);
    }
    .pl-state[data-variant="page"] {
      min-block-size: 50vh;
      padding: var(--pl-space-7) var(--pl-space-4);
    }
    .pl-state__title {
      margin: 0;
      font-size: var(--pl-font-size-lg);
      font-weight: var(--pl-font-weight-bold);
      line-height: var(--pl-line-height-tight);
      overflow-wrap: anywhere;
    }
    .pl-state__description {
      margin: 0;
      color: var(--pl-color-text-muted);
      font-size: var(--pl-font-size-md);
      overflow-wrap: anywhere;
    }
    .pl-state__media:empty,
    .pl-state__actions:empty {
      display: none;
    }
  `,
})
export class StateLayoutComponent {
  @Input({ required: true }) title = "";
  @Input() description = "";
  @Input() regionRole: "status" | "alert" | "region" = "region";
  @Input() variant: StateVariant = "card";
  @Input() busy = false;
  @Input() headingLevel = 2;

  private readonly baseId = `pl-state-${nextId++}`;
  protected readonly titleId = `${this.baseId}-title`;
  protected readonly descriptionId = `${this.baseId}-description`;
}
