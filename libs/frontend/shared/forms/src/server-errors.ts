import { signal, type Signal } from "@angular/core";
import type { AbstractControl, FormGroup } from "@angular/forms";
import type { ApiError } from "@pantryloop/frontend/shared/models";

/** Error key set on a control for a server-reported issue. Distinct from the client `zod` key. */
export const SERVER_ERROR = "server";
/** Error key set on the group for server issues that map to no control. Value is a string array. */
export const SERVER_FORM_ERROR = "serverForm";

export type ServerIssue = NonNullable<ApiError["issues"]>[number];

export interface ServerErrorResult {
  /** Names of the controls that received a server error. */
  readonly mapped: readonly string[];
  /** Messages placed in the form-level error. */
  readonly unmapped: readonly string[];
}

/** Finds the control for an issue path: the full path first, then its top-level segment. */
function findControl(
  form: FormGroup,
  path: string,
): { name: string; control: AbstractControl } | null {
  const candidates = [path, path.split(/[.[]/)[0] ?? ""];
  for (const name of candidates) {
    if (name === "") continue;
    const control = form.controls[name] as AbstractControl | undefined;
    if (control !== undefined) return { name, control };
  }
  return null;
}

/**
 * Maps `VALIDATION_FAILED` issues onto the controls of a form built by `zodObjectToForm`.
 * Mapped issues set the `server` error and mark the control touched so the field shows it.
 * Issues without a matching control go to a form-level `serverForm` error.
 * Both kinds clear on their own: Angular re-runs validators when the user edits the control,
 * which replaces the error set. Returns what was mapped. Other error codes are ignored.
 */
export function applyServerErrors(
  form: FormGroup,
  error: Pick<ApiError, "code" | "issues">,
): ServerErrorResult {
  if (error.code !== "VALIDATION_FAILED") return { mapped: [], unmapped: [] };
  const mapped: string[] = [];
  const unmapped: string[] = [];
  const seen = new Set<string>();
  for (const issue of error.issues ?? []) {
    const target = findControl(form, issue.path);
    if (target === null || seen.has(target.name)) {
      if (target === null) unmapped.push(issue.message);
      continue;
    }
    seen.add(target.name);
    // Server error first so controlErrorKey reports it ahead of client errors.
    target.control.setErrors({
      [SERVER_ERROR]: issue.message,
      ...target.control.errors,
    });
    target.control.markAsTouched();
    mapped.push(target.name);
  }
  if (unmapped.length > 0)
    form.setErrors({ ...form.errors, [SERVER_FORM_ERROR]: unmapped });
  return { mapped, unmapped };
}

/** Form-level server messages, or an empty array. */
export function formServerErrors(form: AbstractControl): readonly string[] {
  const value: unknown = form.errors?.[SERVER_FORM_ERROR];
  return Array.isArray(value)
    ? (value as unknown[]).filter((v): v is string => typeof v === "string")
    : [];
}

const INVALID_SELECTOR =
  '[aria-invalid="true"], input.ng-invalid, select.ng-invalid, textarea.ng-invalid';

/**
 * Focuses the first invalid field in document order inside `root`. Call it after the view
 * has rendered the error state. Returns true when something was focused.
 */
export function focusFirstInvalid(root: ParentNode): boolean {
  const target = root.querySelector<HTMLElement>(INVALID_SELECTOR);
  if (target === null) return false;
  target.focus();
  return true;
}

/**
 * Disables submit while a submission is in flight. Bind `pending()` to the button's
 * `disabled` state. A submit that arrives while one is running is ignored.
 */
export class SubmitGuard {
  private readonly state = signal(false);
  /** True while a submission is in flight. */
  readonly pending: Signal<boolean> = this.state.asReadonly();

  /** Runs `action` unless one is in flight. Resolves to `undefined` when the call was ignored. */
  async run<T>(
    action: () => Promise<T>,
  ): Promise<{ readonly value: T } | undefined> {
    if (this.state()) return undefined;
    this.state.set(true);
    try {
      return { value: await action() };
    } finally {
      this.state.set(false);
    }
  }
}
