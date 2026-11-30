// Validates: Requirements 10.7
import {
  ChangeDetectorRef,
  Component,
  ElementRef,
  inject,
} from "@angular/core";
import { TestBed, type ComponentFixture } from "@angular/core/testing";
import { ReactiveFormsModule, type FormGroup } from "@angular/forms";
import { expectNoAxeViolations } from "@pantryloop/frontend/shared/testing";
import { afterEach, beforeAll, describe, expect, test } from "vitest";
import { z } from "zod";
import {
  FieldControlDirective,
  FormFieldComponent,
} from "./form-field.component.ts";
import { FORM_TRANSLATE } from "./form-translate.ts";
import { applyServerErrors, focusFirstInvalid } from "./server-errors.ts";
import { initAngularTestEnvironment } from "./test-setup.ts";
import { zodObjectToForm } from "./zod-form.ts";

const schema = z.object({
  name: z.string({ error: "err.name" }).min(1, "err.name"),
  email: z.string({ error: "err.email" }).min(3, "err.email"),
});

@Component({
  selector: "pl-a11y-host",
  standalone: true,
  imports: [ReactiveFormsModule, FormFieldComponent, FieldControlDirective],
  template: `
    <form [formGroup]="form" (ngSubmit)="submit()" novalidate>
      <pl-form-field
        controlId="name"
        labelKey="label.name"
        hintKey="hint.name"
        [required]="true"
        [control]="form.controls['name']"
      >
        <input
          plFieldControl
          type="text"
          [formControl]="form.controls['name']"
        />
      </pl-form-field>
      <pl-form-field
        controlId="email"
        labelKey="label.email"
        [required]="true"
        [control]="form.controls['email']"
      >
        <input
          plFieldControl
          type="text"
          [formControl]="form.controls['email']"
        />
      </pl-form-field>
      <button type="submit">Save</button>
    </form>
  `,
})
class HostComponent {
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly el = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly built = zodObjectToForm(schema);
  readonly form: FormGroup = this.built.form;

  submit(): void {
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      this.cdr.detectChanges();
      focusFirstInvalid(this.el.nativeElement);
    }
  }
}

const messages: Record<string, string> = {
  "label.name": "Name",
  "hint.name": "Your full name",
  "label.email": "Email",
  "err.name": "Name is required",
  "err.email": "Email is too short",
  "srv.email": "Email is already registered",
};

describe("field error announcement", () => {
  let fixture: ComponentFixture<HostComponent>;
  let root: HTMLElement;

  beforeAll(() => {
    initAngularTestEnvironment();
  });

  afterEach(() => {
    fixture.destroy();
    TestBed.resetTestingModule();
  });

  function render(): void {
    TestBed.configureTestingModule({
      providers: [
        {
          provide: FORM_TRANSLATE,
          useValue: (key: string) => messages[key] ?? key,
        },
      ],
    });
    fixture = TestBed.createComponent(HostComponent);
    root = fixture.nativeElement as HTMLElement;
    // Focus only works on elements attached to the document.
    document.body.appendChild(root);
    fixture.detectChanges();
  }

  const input = (id: string): HTMLInputElement =>
    root.querySelector<HTMLInputElement>(`#${id}`) as HTMLInputElement;
  const submit = (): void => {
    root.querySelector("form")?.dispatchEvent(new Event("submit"));
    fixture.detectChanges();
  };
  const setValue = (id: string, value: string): void => {
    const el = input(id);
    el.value = value;
    el.dispatchEvent(new Event("input"));
    fixture.detectChanges();
  };

  test("starts clean: no alert, no aria-invalid, only the hint is described", async () => {
    render();
    expect(root.querySelector('[role="alert"]')).toBeNull();
    expect(input("name").getAttribute("aria-invalid")).toBeNull();
    expect(input("name").getAttribute("aria-describedby")).toBe("name-hint");
    expect(input("email").getAttribute("aria-describedby")).toBeNull();
    await expectNoAxeViolations(root);
  });

  test("submitting an invalid form links each error text through aria-describedby and sets aria-invalid", async () => {
    render();
    submit();
    for (const [id, text] of [
      ["name", "Name is required"],
      ["email", "Email is too short"],
    ] as const) {
      const control = input(id);
      const errorId = control
        .getAttribute("aria-describedby")
        ?.split(" ")
        .at(-1);
      expect(errorId).toBe(`${id}-error`);
      const error = root.querySelector(`#${errorId}`);
      expect(error?.textContent?.trim()).toBe(text);
      expect(control.getAttribute("aria-invalid")).toBe("true");
    }
    expect(input("name").getAttribute("aria-describedby")).toBe(
      "name-hint name-error",
    );
    await expectNoAxeViolations(root);
  });

  test("renders each error with role=alert", () => {
    render();
    submit();
    const alerts = [...root.querySelectorAll('[role="alert"]')];
    expect(alerts.map((a) => a.textContent?.trim())).toEqual([
      "Name is required",
      "Email is too short",
    ]);
  });

  test("moves focus to the first invalid field on submit", () => {
    render();
    expect(document.activeElement).not.toBe(input("name"));
    submit();
    expect(document.activeElement).toBe(input("name"));
  });

  test("focuses the first field that is still invalid after the earlier one is fixed", () => {
    render();
    setValue("name", "Asha");
    submit();
    expect(document.activeElement).toBe(input("email"));
    expect(input("name").getAttribute("aria-invalid")).toBeNull();
  });

  test("toggles aria-invalid and removes the alert when the value becomes valid", async () => {
    render();
    submit();
    expect(input("name").getAttribute("aria-invalid")).toBe("true");
    setValue("name", "Asha");
    expect(input("name").getAttribute("aria-invalid")).toBeNull();
    expect(input("name").getAttribute("aria-describedby")).toBe("name-hint");
    expect(root.querySelector("#name-error")).toBeNull();
    await expectNoAxeViolations(root);
  });

  test("announces a server error mapped by applyServerErrors and focuses its field", async () => {
    render();
    setValue("name", "Asha");
    setValue("email", "asha@example.org");
    expect(fixture.componentInstance.form.valid).toBe(true);
    applyServerErrors(fixture.componentInstance.form, {
      code: "VALIDATION_FAILED",
      issues: [{ path: "email", message: "srv.email" }],
    });
    fixture.detectChanges();
    const email = input("email");
    expect(email.getAttribute("aria-invalid")).toBe("true");
    expect(email.getAttribute("aria-describedby")).toBe("email-error");
    const alert = root.querySelector("#email-error");
    expect(alert?.getAttribute("role")).toBe("alert");
    expect(alert?.textContent?.trim()).toBe("Email is already registered");
    expect(focusFirstInvalid(root)).toBe(true);
    expect(document.activeElement).toBe(email);
    await expectNoAxeViolations(root);
  });

  test("focusFirstInvalid returns false and moves nothing when every field is valid", () => {
    render();
    setValue("name", "Asha");
    setValue("email", "asha@example.org");
    input("name").focus();
    expect(focusFirstInvalid(root)).toBe(false);
    expect(document.activeElement).toBe(input("name"));
  });
});
