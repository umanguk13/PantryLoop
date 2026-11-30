import "@angular/compiler";
import { describe, expect, test } from "vitest";
import { z } from "zod";
import {
  SERVER_ERROR,
  SERVER_FORM_ERROR,
  SubmitGuard,
  applyServerErrors,
  focusFirstInvalid,
  formServerErrors,
} from "./server-errors.ts";
import { controlErrorKey, zodObjectToForm } from "./zod-form.ts";

const schema = z.object({
  name: z.string({ error: "err.name" }).min(1, "err.name"),
  email: z.string().optional(),
});

describe("applyServerErrors", () => {
  test("maps an issue onto its control with the server key and marks it touched", () => {
    const { form } = zodObjectToForm(schema, { name: "Asha" });
    const result = applyServerErrors(form, {
      code: "VALIDATION_FAILED",
      issues: [{ path: "email", message: "srv.email" }],
    });
    const email = form.controls["email"];
    expect(result).toEqual({ mapped: ["email"], unmapped: [] });
    expect(email?.errors).toEqual({ [SERVER_ERROR]: "srv.email" });
    expect(email?.touched).toBe(true);
    expect(controlErrorKey(email as never)).toBe("srv.email");
  });

  test("clears the server error when the user edits the field", () => {
    const { form } = zodObjectToForm(schema, { name: "Asha" });
    applyServerErrors(form, {
      code: "VALIDATION_FAILED",
      issues: [{ path: "name", message: "srv.name" }],
    });
    expect(form.controls["name"]?.invalid).toBe(true);
    form.controls["name"]?.setValue("Asha K");
    expect(form.controls["name"]?.errors).toBeNull();
    expect(form.valid).toBe(true);
  });

  test("keeps the client error behind the server error and falls back to it after editing", () => {
    const { form } = zodObjectToForm(schema, { name: "" });
    applyServerErrors(form, {
      code: "VALIDATION_FAILED",
      issues: [{ path: "name", message: "srv.name" }],
    });
    expect(controlErrorKey(form.controls["name"] as never)).toBe("srv.name");
    form.controls["name"]?.setValue("");
    expect(controlErrorKey(form.controls["name"] as never)).toBe("err.name");
  });

  test("maps nested paths to their top-level control", () => {
    const { form } = zodObjectToForm(schema, { name: "Asha" });
    const result = applyServerErrors(form, {
      code: "VALIDATION_FAILED",
      issues: [{ path: "email.0", message: "m" }],
    });
    expect(result.mapped).toEqual(["email"]);
  });

  test("puts unmapped issues in a form-level error that clears on edit", () => {
    const { form } = zodObjectToForm(schema, { name: "Asha" });
    const result = applyServerErrors(form, {
      code: "VALIDATION_FAILED",
      issues: [
        { path: "unknown", message: "srv.a" },
        { path: "", message: "srv.b" },
      ],
    });
    expect(result.unmapped).toEqual(["srv.a", "srv.b"]);
    expect(form.errors?.[SERVER_FORM_ERROR]).toEqual(["srv.a", "srv.b"]);
    expect(formServerErrors(form)).toEqual(["srv.a", "srv.b"]);
    form.controls["name"]?.setValue("Asha K");
    expect(formServerErrors(form)).toEqual([]);
  });

  test("ignores other error codes", () => {
    const { form } = zodObjectToForm(schema, { name: "Asha" });
    expect(
      applyServerErrors(form, {
        code: "INTERNAL_ERROR",
        issues: [{ path: "name", message: "x" }],
      }),
    ).toEqual({
      mapped: [],
      unmapped: [],
    });
    expect(form.valid).toBe(true);
  });
});

describe("focusFirstInvalid", () => {
  test("focuses the first invalid field in document order", () => {
    document.body.innerHTML = `<form><input id="a"><input id="b" aria-invalid="true"><input id="c" aria-invalid="true"></form>`;
    expect(focusFirstInvalid(document.body)).toBe(true);
    expect(document.activeElement?.id).toBe("b");
  });

  test("returns false when nothing is invalid", () => {
    document.body.innerHTML = `<input id="a">`;
    expect(focusFirstInvalid(document.body)).toBe(false);
  });
});

describe("SubmitGuard", () => {
  test("exposes pending while running and ignores re-entrant submits", async () => {
    const guard = new SubmitGuard();
    let release: () => void = () => undefined;
    let calls = 0;
    const first = guard.run(
      () =>
        new Promise<string>((resolve) => {
          calls += 1;
          release = () => {
            resolve("ok");
          };
        }),
    );
    expect(guard.pending()).toBe(true);
    const second = await guard.run(() => {
      calls += 1;
      return Promise.resolve("again");
    });
    expect(second).toBeUndefined();
    release();
    expect(await first).toEqual({ value: "ok" });
    expect(calls).toBe(1);
    expect(guard.pending()).toBe(false);
  });

  test("resets pending when the action rejects", async () => {
    const guard = new SubmitGuard();
    await expect(
      guard.run(() => Promise.reject(new Error("boom"))),
    ).rejects.toThrow("boom");
    expect(guard.pending()).toBe(false);
    expect(await guard.run(() => Promise.resolve(1))).toEqual({ value: 1 });
  });
});
