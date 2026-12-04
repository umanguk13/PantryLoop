import { ChangeDetectionStrategy, Component } from "@angular/core";
import { FormControl, ReactiveFormsModule } from "@angular/forms";
import {
  FieldControlDirective,
  FormFieldComponent,
  ZOD_ERROR,
} from "@pantryloop/frontend/shared/forms";

/** Form field in its plain, required and error states. The error control is touched and invalid. */
@Component({
  selector: "pl-dev-gallery-forms",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, FormFieldComponent, FieldControlDirective],
  template: `
    <section class="gallery-section" aria-labelledby="gallery-forms-title">
      <h2 id="gallery-forms-title">Form field (pl-form-field)</h2>
      <div class="gallery-form">
        <pl-form-field
          controlId="gallery-name"
          labelKey="gallery.form.name.label"
          hintKey="gallery.form.name.hint"
          [required]="true"
          [control]="name"
        >
          <input plFieldControl type="text" [formControl]="name" />
        </pl-form-field>
        <pl-form-field
          controlId="gallery-note"
          labelKey="gallery.form.note.label"
          hintKey="gallery.form.note.hint"
          [control]="note"
        >
          <input plFieldControl type="text" [formControl]="note" />
        </pl-form-field>
        <pl-form-field
          controlId="gallery-quantity"
          labelKey="gallery.form.quantity.label"
          [required]="true"
          [control]="quantity"
        >
          <input plFieldControl type="text" [formControl]="quantity" />
        </pl-form-field>
      </div>
    </section>
  `,
  styles: `
    .gallery-section {
      display: grid;
      gap: var(--pl-space-3);
    }
    .gallery-form {
      display: grid;
      gap: var(--pl-space-4);
      max-inline-size: 28rem;
    }
  `,
})
export class GalleryFormsComponent {
  protected readonly name = new FormControl("Vegetable curry", {
    nonNullable: true,
  });
  protected readonly note = new FormControl("", { nonNullable: true });
  /** Always invalid. A validator, not `setErrors`, because binding the control re-runs validators. */
  protected readonly quantity = new FormControl("0", {
    nonNullable: true,
    validators: [() => ({ [ZOD_ERROR]: "gallery.form.quantity.error" })],
  });

  constructor() {
    this.quantity.markAsTouched();
  }
}
