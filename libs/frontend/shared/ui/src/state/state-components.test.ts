import "../test-setup.ts";
import { Component } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import type { ApiError } from "@pantryloop/frontend/shared/models";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { initAngularTestEnvironment } from "../test-setup.ts";
import {
  EmptyStateComponent,
  ErrorStateComponent,
  ForbiddenStateComponent,
  LoadingStateComponent,
  OfflineStateComponent,
  UI_TRANSLATE,
} from "../index.ts";
import type { StateVariant } from "../index.ts";

const messages: Record<string, string> = {
  "t.empty.title": "Nothing here",
  "t.empty.desc": "Nothing yet",
  "err.network": "Check your connection",
  "ui.state.error.title": "Something went wrong",
  "ui.state.retry": "Try again",
  "ui.state.loading.label": "Loading",
  "ui.state.offline.title": "You are offline",
  "ui.state.forbidden.title": "No access",
};

const error: ApiError = {
  kind: "network",
  code: "SERVER_CODE_XYZ",
  status: 503,
  correlationId: "corr-123",
  retryable: true,
  details: { message: "raw server message with stack at line 5" },
  i18nKey: "err.network",
};

@Component({
  standalone: true,
  imports: [
    LoadingStateComponent,
    EmptyStateComponent,
    ErrorStateComponent,
    OfflineStateComponent,
    ForbiddenStateComponent,
  ],
  template: `
    <pl-loading-state [variant]="variant" [delayMs]="delay" />
    <pl-empty-state
      [variant]="variant"
      titleKey="t.empty.title"
      descriptionKey="t.empty.desc"
    />
    <pl-error-state
      [variant]="variant"
      [error]="error"
      (retry)="retries = retries + 1"
    />
    <pl-offline-state [variant]="variant" />
    <pl-forbidden-state [variant]="variant" />
  `,
})
class HostComponent {
  variant: StateVariant = "card";
  delay = 0;
  error = error;
  retries = 0;
}

function render(variant: StateVariant, delay = 0, err: ApiError = error) {
  TestBed.configureTestingModule({
    providers: [
      { provide: UI_TRANSLATE, useValue: (k: string) => messages[k] ?? k },
    ],
  });
  const fixture = TestBed.createComponent(HostComponent);
  fixture.componentInstance.variant = variant;
  fixture.componentInstance.delay = delay;
  fixture.componentInstance.error = err;
  fixture.detectChanges();
  return fixture;
}

describe("state components (Requirements 8.2 to 8.5)", () => {
  beforeAll(() => {
    initAngularTestEnvironment();
  });
  afterEach(() => {
    vi.useRealTimers();
    TestBed.resetTestingModule();
  });

  for (const variant of ["card", "list", "page"] as const) {
    it(`renders every state in a ${variant}`, () => {
      const root = render(variant).nativeElement as HTMLElement;
      for (const tag of [
        "pl-loading-state",
        "pl-empty-state",
        "pl-error-state",
        "pl-offline-state",
        "pl-forbidden-state",
      ]) {
        expect(root.querySelector(tag)).not.toBeNull();
      }
      expect(root.querySelectorAll(`[data-variant="${variant}"]`).length).toBe(
        5,
      );
    });
  }

  it("renders empty title and description from translation keys", () => {
    const root = render("list").nativeElement as HTMLElement;
    const empty = root.querySelector("pl-empty-state") as HTMLElement;
    expect(empty.textContent).toContain("Nothing here");
    expect(empty.textContent).toContain("Nothing yet");
  });

  it("loading is aria-busy with a named progress indicator after the delay", () => {
    vi.useFakeTimers();
    const fixture = render("page", 300);
    const root = fixture.nativeElement as HTMLElement;
    const region = root.querySelector("pl-loading-state [aria-busy]");
    expect(region?.getAttribute("aria-busy")).toBe("true");
    expect(
      root.querySelector("pl-loading-state [role=progressbar]"),
    ).toBeNull();
    vi.advanceTimersByTime(300);
    fixture.detectChanges();
    const bar = root.querySelector("pl-loading-state [role=progressbar]");
    expect(bar?.getAttribute("aria-label")).toBe("Loading");
  });

  it("error renders the i18nKey message, never server data, and offers retry", () => {
    const fixture = render("card");
    const root = fixture.nativeElement as HTMLElement;
    const el = root.querySelector("pl-error-state") as HTMLElement;
    expect(el.textContent).toContain("Check your connection");
    expect(el.textContent).not.toContain("raw server message");
    expect(el.textContent).not.toContain("SERVER_CODE_XYZ");
    expect(el.textContent).not.toContain("corr-123");
    (el.querySelector("button") as HTMLButtonElement).click();
    expect(fixture.componentInstance.retries).toBe(1);
  });

  it("error hides retry when the error is not retryable", () => {
    const fixture = render("card", 0, { ...error, retryable: false });
    const el = (fixture.nativeElement as HTMLElement).querySelector(
      "pl-error-state",
    ) as HTMLElement;
    expect(el.querySelector("button")).toBeNull();
  });
});
