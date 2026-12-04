import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  Directive,
  Input,
  computed,
  inject,
  signal,
} from "@angular/core";
import type { AbstractControl } from "@angular/forms";
import type { Subscription } from "rxjs";
import { FORM_TRANSLATE } from "./form-translate.ts";
import { controlErrorKey } from "./zod-form.ts";

/**
 * Label, hint, error and required state around one control.
 * All text arrives as translation keys. Put `plFieldControl` on the projected control so it
 * gets the id, aria-describedby, aria-invalid and aria-required wiring.
 */
@Component({
  selector: "pl-form-field",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="pl-field" [class.pl-field--invalid]="showError()">
      <label class="pl-field__label" [attr.for]="controlId">
        {{ t(labelKey) }}
        @if (required) {
          <span class="pl-field__required" aria-hidden="true"></span>
        }
      </label>
      @if (hintKey) {
        <p class="pl-field__hint" [id]="hintId">{{ t(hintKey) }}</p>
      }
      <ng-content />
      @if (showError()) {
        <p class="pl-field__error" role="alert" [id]="errorId">
          {{ t(errorKey() ?? "") }}
        </p>
      }
    </div>
  `,
  styles: `
    .pl-field {
      display: flex;
      flex-direction: column;
      gap: var(--pl-space-1);
    }
    .pl-field__label {
      color: var(--pl-color-text);
      font-weight: var(--pl-font-weight-medium);
    }
    .pl-field__required::after {
      content: "*";
      margin-inline-start: var(--pl-space-1);
      color: var(--pl-color-error);
    }
    .pl-field__hint {
      margin: 0;
      color: var(--pl-color-text-muted);
    }
    .pl-field__error {
      margin: 0;
      color: var(--pl-color-error);
    }
  `,
})
export class FormFieldComponent {
  @Input({ required: true }) controlId = "";
  @Input({ required: true }) labelKey = "";
  @Input() hintKey: string | null = null;
  @Input() required = false;

  /** The error is shown once the user has touched or changed the control. */
  @Input({ required: true })
  set control(value: AbstractControl) {
    this.subscription?.unsubscribe();
    this.controlRef.set(value);
    this.subscription = value.events.subscribe(() => {
      this.revision.update((n) => n + 1);
    });
  }

  protected readonly t = inject(FORM_TRANSLATE);
  private readonly controlRef = signal<AbstractControl | null>(null);
  private readonly revision = signal(0);
  private subscription: Subscription | undefined;

  readonly errorKey = computed(() => {
    this.revision();
    const control = this.controlRef();
    return control === null ? null : controlErrorKey(control);
  });
  readonly showError = computed(() => {
    this.revision();
    const control = this.controlRef();
    return (
      control !== null &&
      control.invalid &&
      (control.touched || control.dirty) &&
      this.errorKey() !== null
    );
  });

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.subscription?.unsubscribe();
    });
  }

  get hintId(): string {
    return `${this.controlId}-hint`;
  }
  get errorId(): string {
    return `${this.controlId}-error`;
  }

  describedBy(): string | null {
    const ids: string[] = [];
    if (this.hintKey !== null) ids.push(this.hintId);
    if (this.showError()) ids.push(this.errorId);
    return ids.length > 0 ? ids.join(" ") : null;
  }
}

/** Applies the accessibility attributes of the enclosing `pl-form-field` to a native control. */
@Directive({
  selector: "[plFieldControl]",
  standalone: true,
  host: {
    "[id]": "field.controlId",
    "[attr.aria-describedby]": "field.describedBy()",
    "[attr.aria-invalid]": "field.showError() ? 'true' : null",
    "[attr.aria-required]": "field.required ? 'true' : null",
  },
})
export class FieldControlDirective {
  protected readonly field = inject(FormFieldComponent);
}
