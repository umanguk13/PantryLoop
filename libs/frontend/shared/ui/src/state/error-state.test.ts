import "../test-setup.ts";
import { Component } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { API_ERROR_KINDS } from "@pantryloop/frontend/shared/models";
import type {
  ApiError,
  ApiErrorKind,
} from "@pantryloop/frontend/shared/models";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { initAngularTestEnvironment } from "../test-setup.ts";
import { ErrorStateComponent, UI_TRANSLATE } from "../index.ts";

// Validates: Requirements 8.5, 8.7

const keyFor = (kind: ApiErrorKind) => `ui.errors.${kind}`;
const textFor = (kind: ApiErrorKind) => `Translated text for ${kind}`;
const messages: Record<string, string> = {
  "ui.state.error.title": "Something went wrong",
  "ui.state.retry": "Try again",
  ...Object.fromEntries(API_ERROR_KINDS.map((k) => [keyFor(k), textFor(k)])),
};

@Component({
  standalone: true,
  imports: [ErrorStateComponent],
  template: `<pl-error-state [error]="error" />`,
})
class HostComponent {
  error!: ApiError;
}

function render(error: ApiError): HTMLElement {
  TestBed.configureTestingModule({
    providers: [
      {
        provide: UI_TRANSLATE,
        useValue: (k: string) => messages[k] ?? `MISSING:${k}`,
      },
    ],
  });
  const fixture = TestBed.createComponent(HostComponent);
  fixture.componentInstance.error = error;
  fixture.detectChanges();
  return fixture.nativeElement as HTMLElement;
}

describe("error state renders only translated i18nKey text", () => {
  beforeAll(() => {
    initAngularTestEnvironment();
  });
  afterEach(() => {
    TestBed.resetTestingModule();
  });

  for (const kind of API_ERROR_KINDS) {
    it(`kind ${kind}: the message is the translation of its i18nKey`, () => {
      const root = render({
        kind,
        code: "ANY",
        retryable: false,
        i18nKey: keyFor(kind),
      });
      const text = root.textContent ?? "";
      expect(text).toContain(textFor(kind));
      expect(text).not.toContain("MISSING:");
      // Other kinds' messages are absent, so the text is tied to this error's key.
      for (const other of API_ERROR_KINDS) {
        if (other !== kind) expect(text).not.toContain(textFor(other));
      }
    });
  }

  it("never renders hostile server message, details, issues, stack, email or phone", () => {
    const hostile = {
      kind: "internal",
      code: "HOSTILE_CODE_77",
      status: 500,
      correlationId: "corr-hostile-99",
      retryable: true,
      retryAfterSeconds: 424242,
      details: {
        message: "SERVER-RAW-MESSAGE",
        email: "donor.private@example.org",
        phone: "+91 98765 43210",
        stack: "Error: boom at /srv/app/db.ts:12:3",
        tags: ["TAG-LEAK"],
      },
      issues: [
        { path: "address", message: "ISSUE-LEAK <img src=x onerror=alert(1)>" },
      ],
      i18nKey: keyFor("internal"),
      // Not part of ApiError, but a careless normalizer or a test double could attach them.
      message: "SERVER-RAW-MESSAGE <script>alert(1)</script>",
      stack: "Error: boom at /srv/app/db.ts:12:3",
    } as unknown as ApiError;
    const root = render(hostile);
    const text = root.textContent ?? "";
    expect(text).toContain(textFor("internal"));
    for (const leak of [
      "SERVER-RAW-MESSAGE",
      "HOSTILE_CODE_77",
      "corr-hostile-99",
      "424242",
      "donor.private@example.org",
      "+91 98765 43210",
      "98765",
      "/srv/app/db.ts",
      "TAG-LEAK",
      "ISSUE-LEAK",
      "boom",
    ]) {
      expect(text).not.toContain(leak);
      expect(root.innerHTML).not.toContain(leak);
    }
    expect(root.querySelector("script, img")).toBeNull();
  });
});
