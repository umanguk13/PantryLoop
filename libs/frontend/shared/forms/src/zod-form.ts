import {
  FormControl,
  FormGroup,
  type AbstractControl,
  type ValidationErrors,
  type ValidatorFn,
} from "@angular/forms";
import {
  validateWithSchema,
  type FieldErrors,
} from "@pantryloop/frontend/shared/validation";
import type { z } from "zod";

/** Error key set on a control by the Zod bridge. The value is a translation key. */
export const ZOD_ERROR = "zod";
/** Error key set on the group for issues that no single control reports (cross-field, form-level). */
export const ZOD_FORM_ERROR = "zodForm";

export type SchemaFormControls = Record<string, FormControl<unknown>>;

export interface SchemaForm {
  readonly form: FormGroup<SchemaFormControls>;
  /** True for fields whose schema rejects `undefined`. Drives the required state of form fields. */
  readonly required: Readonly<Record<string, boolean>>;
}

/**
 * Blank text and null count as missing for optional fields, unless the schema accepts that
 * value as it is (for example a nullable field).
 */
function normalizeFieldValue(field: z.ZodType, raw: unknown): unknown {
  if (
    (raw === "" || raw === null) &&
    !field.safeParse(raw).success &&
    field.safeParse(undefined).success
  ) {
    return undefined;
  }
  return raw;
}

/** Schema messages are translation keys. */
export function zodControlValidator(field: z.ZodType): ValidatorFn {
  return (control: AbstractControl): ValidationErrors | null => {
    const result = field.safeParse(normalizeFieldValue(field, control.value));
    if (result.success) return null;
    return { [ZOD_ERROR]: result.error.issues[0]?.message ?? "" };
  };
}

/**
 * Validates the whole object and reports only issues the per-control validators do not already show.
 * This covers refinements across fields and form-level issues.
 */
export function zodGroupValidator(schema: z.ZodObject): ValidatorFn {
  return (group: AbstractControl): ValidationErrors | null => {
    if (!(group instanceof FormGroup)) return null;
    const result = validateWithSchema(
      schema,
      normalizeValue(schema, group.getRawValue() as Record<string, unknown>),
    );
    if (result.ok) return null;
    const extra: Record<string, string> = {};
    for (const [path, message] of Object.entries(result.errors)) {
      const control = group.controls[path] as AbstractControl | undefined;
      if (control === undefined || control.errors === null)
        extra[path] = message;
    }
    return Object.keys(extra).length > 0
      ? { [ZOD_FORM_ERROR]: extra satisfies FieldErrors }
      : null;
  };
}

function normalizeValue(
  schema: z.ZodObject,
  value: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, field] of Object.entries(schema.shape) as [
    string,
    z.ZodType,
  ][]) {
    out[name] = normalizeFieldValue(field, value[name]);
  }
  return out;
}

/** Builds a reactive FormGroup from a Zod object schema. Top-level keys become controls. */
export function zodObjectToForm(
  schema: z.ZodObject,
  initialValue: Readonly<Record<string, unknown>> = {},
): SchemaForm {
  const controls: SchemaFormControls = {};
  const required: Record<string, boolean> = {};
  for (const [name, field] of Object.entries(schema.shape) as [
    string,
    z.ZodType,
  ][]) {
    controls[name] = new FormControl<unknown>(initialValue[name] ?? null, {
      validators: [zodControlValidator(field)],
    });
    required[name] = !field.safeParse(undefined).success;
  }
  const form = new FormGroup<SchemaFormControls>(controls, {
    validators: [zodGroupValidator(schema)],
  });
  return { form, required };
}

/**
 * First translation key a control reports, or null. Values that are not strings (built-in
 * validator flags such as `required: true`) are ignored. Group-level Zod issues for this
 * control are used when the control itself has no error.
 */
export function controlErrorKey(control: AbstractControl): string | null {
  const own = firstStringError(control.errors);
  if (own !== null) return own;
  const parent = control.parent;
  if (parent === null) return null;
  const groupErrors: unknown = parent.errors?.[ZOD_FORM_ERROR];
  if (typeof groupErrors !== "object" || groupErrors === null) return null;
  const name = Object.entries(
    parent instanceof FormGroup ? parent.controls : {},
  ).find(([, c]) => c === control)?.[0];
  if (name === undefined) return null;
  const message = (groupErrors as Record<string, unknown>)[name];
  return typeof message === "string" && message !== "" ? message : null;
}

function firstStringError(errors: ValidationErrors | null): string | null {
  if (errors === null) return null;
  for (const value of Object.values(errors) as unknown[]) {
    if (typeof value === "string" && value !== "") return value;
  }
  return null;
}
