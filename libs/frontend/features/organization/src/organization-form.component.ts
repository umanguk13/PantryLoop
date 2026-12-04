import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ElementRef,
  Input,
  inject,
  output,
} from "@angular/core";
import { ReactiveFormsModule, type FormControl } from "@angular/forms";
import { TranslocoPipe } from "@jsverse/transloco";
import { registerSessionScoped } from "@pantryloop/frontend/core/auth";
import {
  FieldControlDirective,
  FormFieldComponent,
  focusFirstInvalid,
  zodObjectToForm,
} from "@pantryloop/frontend/shared/forms";
import { ButtonComponent } from "@pantryloop/frontend/shared/ui";
import {
  registrationSchema,
  type OrganizationProfile,
  type Registration,
} from "./organization-api.ts";

// i18n-used: organization.legalName, organization.displayName, organization.publicLabel, organization.description
// i18n-used: organization.type, organization.edit
@Component({
  selector: "pl-organization-form",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ReactiveFormsModule,
    TranslocoPipe,
    FieldControlDirective,
    FormFieldComponent,
    ButtonComponent,
  ],
  template: `
    <form [formGroup]="form" (ngSubmit)="submit()" novalidate>
      <fieldset [disabled]="pending">
        <legend>
          {{
            (editing ? "organization.edit" : "organization.register")
              | transloco
          }}
        </legend>
        @if (!editing) {
          <pl-form-field
            controlId="organization-type"
            labelKey="organization.type"
            [required]="true"
            [control]="control('organizationType')"
          >
            <select plFieldControl [formControl]="control('organizationType')">
              <option value="DONOR">
                {{ "shell.organizationTypeDONOR" | transloco }}
              </option>
              <option value="NGO">
                {{ "shell.organizationTypeNGO" | transloco }}
              </option>
              <option value="DELIVERY_PARTNER">
                {{ "shell.organizationTypeDELIVERY_PARTNER" | transloco }}
              </option>
            </select>
          </pl-form-field>
        }
        @for (field of fields; track field.name) {
          <pl-form-field
            [controlId]="'organization-' + field.name"
            [labelKey]="'organization.' + field.name"
            [required]="field.required"
            [control]="control(field.name)"
          >
            @if (field.name === "description") {
              <textarea
                plFieldControl
                [formControl]="control(field.name)"
                maxlength="2000"
                rows="4"
              ></textarea>
            } @else {
              <input
                plFieldControl
                [formControl]="control(field.name)"
                [attr.maxlength]="field.max"
              />
            }
          </pl-form-field>
        }
        <pl-button type="submit" [disabled]="pending">{{
          "organization.save" | transloco
        }}</pl-button>
      </fieldset>
    </form>
  `,
  styles: `
    fieldset {
      display: grid;
      gap: var(--pl-space-4);
      min-inline-size: 0;
      border: 0;
      padding: 0;
    }
    input,
    select,
    textarea {
      box-sizing: border-box;
      inline-size: 100%;
      min-block-size: 2.75rem;
      font: inherit;
      padding: var(--pl-space-2);
    }
    input:focus-visible,
    select:focus-visible,
    textarea:focus-visible {
      outline: 2px solid var(--pl-color-focus-ring);
      outline-offset: 2px;
    }
    form {
      max-inline-size: 42rem;
    }
  `,
})
export class OrganizationFormComponent {
  @Input() pending = false;
  @Input() editing = false;
  @Input() set profile(value: OrganizationProfile | null) {
    if (value !== null)
      this.form.reset({
        ...value,
        publicLabel: value.publicLabel ?? "",
        description: value.description ?? "",
      });
  }
  readonly submitted = output<Registration>();
  protected readonly form = zodObjectToForm(registrationSchema, {
    organizationType: "DONOR",
    publicLabel: "",
    description: "",
  }).form;
  protected readonly fields = [
    { name: "legalName", max: 200, required: true },
    { name: "displayName", max: 200, required: true },
    { name: "publicLabel", max: 100, required: false },
    { name: "description", max: 2000, required: false },
  ] as const;
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly cdr = inject(ChangeDetectorRef);
  constructor() {
    registerSessionScoped("organization.profile-form", () =>
      this.form.reset({
        organizationType: "DONOR",
        publicLabel: "",
        description: "",
      }),
    );
  }
  protected control(name: keyof Registration): FormControl<unknown> {
    const control = this.form.controls[name];
    if (control === undefined)
      throw new Error(`Missing organization control ${name}`);
    return control;
  }
  protected submit(): void {
    if (this.pending) return;
    const result = registrationSchema.safeParse(this.form.getRawValue());
    if (!result.success) {
      this.form.markAllAsTouched();
      this.cdr.detectChanges();
      focusFirstInvalid(this.host.nativeElement);
      return;
    }
    this.submitted.emit(result.data);
  }
}
