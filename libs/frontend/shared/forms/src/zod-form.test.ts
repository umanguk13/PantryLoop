import { Component } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { ReactiveFormsModule, type FormGroup } from "@angular/forms";
import { expectNoAxeViolations } from "@pantryloop/frontend/shared/testing";
import { afterEach, beforeAll, describe, expect, test } from "vitest";
import { z } from "zod";
import { FORM_TRANSLATE } from "./form-translate.ts";
import {
  FieldControlDirective,
  FormFieldComponent,
} from "./form-field.component.ts";
import { initAngularTestEnvironment } from "./test-setup.ts";
import { controlErrorKey, zodObjectToForm } from "./zod-form.ts";

const schema = z
  .object({
    name: z.string({ error: "err.name" }).min(1, "err.name"),
    nickname: z.string().optional(),
    password: z.string({ error: "err.pw" }).min(8, "err.pw"),
    confirm: z.string({ error: "err.confirm" }),
  })
  .refine((v) => v.password === v.confirm, {
    path: ["confirm"],
    message: "err.mismatch",
  });

describe("zodObjectToForm", () => {
  test("creates one control per field and marks required fields", () => {
    const { form, required } = zodObjectToForm(schema);
    expect(Object.keys(form.controls)).toEqual([
      "name",
      "nickname",
      "password",
      "confirm",
    ]);
    expect(required).toEqual({
      name: true,
      nickname: false,
      password: true,
      confirm: true,
    });
  });

  test("reports the schema message key and accepts valid values", () => {
    const { form } = zodObjectToForm(schema, {
      name: "",
      password: "longenough",
      confirm: "longenough",
    });
    expect(form.controls["name"]?.errors).toEqual({ zod: "err.name" });
    expect(controlErrorKey(form.controls["name"] as never)).toBe("err.name");
    form.controls["name"]?.setValue("Asha");
    expect(form.valid).toBe(true);
  });

  test("treats blank text as missing for optional fields", () => {
    const { form } = zodObjectToForm(schema);
    form.controls["nickname"]?.setValue("");
    expect(form.controls["nickname"]?.valid).toBe(true);
  });

  test("surfaces cross-field issues on the matching control", () => {
    const { form } = zodObjectToForm(schema, {
      name: "A",
      password: "longenough",
      confirm: "different",
    });
    expect(form.invalid).toBe(true);
    expect(controlErrorKey(form.controls["confirm"] as never)).toBe(
      "err.mismatch",
    );
  });
});

@Component({
  selector: "pl-test-host",
  standalone: true,
  imports: [ReactiveFormsModule, FormFieldComponent, FieldControlDirective],
  template: `
    <pl-form-field
      controlId="name"
      labelKey="label.name"
      hintKey="hint.name"
      [required]="true"
      [control]="form.controls['name']"
    >
      <input plFieldControl type="text" [formControl]="form.controls['name']" />
    </pl-form-field>
    <pl-form-field
      controlId="nick"
      labelKey="label.nick"
      [control]="form.controls['nickname']"
    >
      <input
        plFieldControl
        type="text"
        [formControl]="form.controls['nickname']"
      />
    </pl-form-field>
  `,
})
class HostComponent {
  readonly form: FormGroup = zodObjectToForm(schema).form;
}

const messages: Record<string, string> = {
  "label.name": "Name",
  "hint.name": "Your full name",
  "label.nick": "Nickname",
  "err.name": "Name is required",
};

describe("pl-form-field", () => {
  beforeAll(() => {
    initAngularTestEnvironment();
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  function render() {
    TestBed.configureTestingModule({
      providers: [
        {
          provide: FORM_TRANSLATE,
          useValue: (key: string) => messages[key] ?? key,
        },
      ],
    });
    const fixture = TestBed.createComponent(HostComponent);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const input = (id: string) =>
      root.querySelector<HTMLInputElement>(`#${id}`) as HTMLInputElement;
    return { fixture, root, input };
  }

  test("associates label, hint and required state with the control", async () => {
    const { root, input } = render();
    const name = input("name");
    expect(root.querySelector("label")?.getAttribute("for")).toBe("name");
    expect(root.querySelector("label")?.textContent).toContain("Name");
    expect(name.getAttribute("aria-describedby")).toBe("name-hint");
    expect(name.getAttribute("aria-required")).toBe("true");
    expect(name.getAttribute("aria-invalid")).toBeNull();
    expect(input("nick").getAttribute("aria-required")).toBeNull();
    expect(input("nick").getAttribute("aria-describedby")).toBeNull();
    await expectNoAxeViolations(root);
  });

  test("shows the translated error only after the control is touched, and wires aria", async () => {
    const { fixture, root, input } = render();
    const name = input("name");
    expect(root.querySelector(".pl-field__error")).toBeNull();
    name.dispatchEvent(new Event("blur"));
    fixture.detectChanges();
    const error = root.querySelector(".pl-field__error");
    expect(error?.textContent?.trim()).toBe("Name is required");
    expect(error?.id).toBe("name-error");
    expect(name.getAttribute("aria-invalid")).toBe("true");
    expect(name.getAttribute("aria-describedby")).toBe("name-hint name-error");
    await expectNoAxeViolations(root);
  });

  test("clears the error when the value becomes valid", () => {
    const { fixture, root, input } = render();
    const name = input("name");
    name.dispatchEvent(new Event("blur"));
    fixture.detectChanges();
    name.value = "Asha";
    name.dispatchEvent(new Event("input"));
    fixture.detectChanges();
    expect(root.querySelector(".pl-field__error")).toBeNull();
    expect(name.getAttribute("aria-invalid")).toBeNull();
  });
});
