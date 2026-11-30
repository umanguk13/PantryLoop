// Validates: Requirements 10.3, 10.4 (and 13.9 for the pseudo-locale layout check)
import "../test-setup.ts";
import { Component, Input } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import type { ApiError } from "@pantryloop/frontend/shared/models";
import {
  expectNoAxeViolations,
  expectNoClippingUnderPseudoLocale,
} from "@pantryloop/frontend/shared/testing";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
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

const VARIANTS: readonly StateVariant[] = ["card", "list", "page"];

const messages: Record<string, string> = {
  "t.empty.title": "Nothing here",
  "t.empty.desc": "Nothing yet",
  "err.network": "Check your connection",
  "ui.state.error.title": "Something went wrong",
  "ui.state.retry": "Try again",
  "ui.state.loading.label": "Loading",
  "ui.state.offline.title": "You are offline",
  "ui.state.offline.description": "Reconnect to continue",
  "ui.state.forbidden.title": "No access",
  "ui.state.forbidden.description": "You cannot view this",
};

/** Test-only stand-in for the en-XA locale: brackets plus padding to at least 140 percent. */
function pseudo(text: string): string {
  const wrapped = `[${text}]`;
  const target = Math.ceil(text.length * 1.4);
  return wrapped.length >= target
    ? wrapped
    : wrapped.slice(0, -1) + "~".repeat(target - wrapped.length) + "]";
}

const error: ApiError = {
  kind: "network",
  code: "X",
  status: 503,
  correlationId: "c",
  retryable: true,
  details: {},
  i18nKey: "err.network",
};

type StateName = "loading" | "empty" | "error" | "offline" | "forbidden";
const STATES: readonly StateName[] = [
  "loading",
  "empty",
  "error",
  "offline",
  "forbidden",
];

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
    @switch (state) {
      @case ("loading") {
        <pl-loading-state [variant]="variant" [delayMs]="0" />
      }
      @case ("empty") {
        <pl-empty-state
          [variant]="variant"
          titleKey="t.empty.title"
          descriptionKey="t.empty.desc"
        />
      }
      @case ("error") {
        <pl-error-state
          [variant]="variant"
          [error]="error"
          (retry)="retries = retries + 1"
        />
      }
      @case ("offline") {
        <pl-offline-state
          [variant]="variant"
          [showRetry]="true"
          (retry)="retries = retries + 1"
        />
      }
      @case ("forbidden") {
        <pl-forbidden-state [variant]="variant" />
      }
    }
  `,
})
class HostComponent {
  @Input() state: StateName = "loading";
  @Input() variant: StateVariant = "card";
  error = error;
  retries = 0;
}

function provide(translate: (k: string) => string): void {
  TestBed.configureTestingModule({
    providers: [{ provide: UI_TRANSLATE, useValue: translate }],
  });
}

function render(state: StateName, variant: StateVariant, parent?: HTMLElement) {
  const fixture = TestBed.createComponent(HostComponent);
  fixture.componentInstance.state = state;
  fixture.componentInstance.variant = variant;
  if (parent) parent.appendChild(fixture.nativeElement as HTMLElement);
  fixture.detectChanges();
  return fixture;
}

function styleText(): string {
  return Array.from(document.querySelectorAll("style"))
    .map((s) => s.textContent ?? "")
    .join("\n");
}

describe("state component accessibility (Requirements 10.3, 10.4)", () => {
  beforeAll(() => {
    initAngularTestEnvironment();
  });
  afterEach(() => {
    TestBed.resetTestingModule();
    document.body.innerHTML = "";
  });

  for (const variant of VARIANTS) {
    describe(`variant ${variant}`, () => {
      for (const state of STATES) {
        it(`${state}: has a role and an accessible name and passes axe`, async () => {
          provide((k) => messages[k] ?? k);
          const fixture = render(state, variant, document.body);
          const root = fixture.nativeElement as HTMLElement;
          const expected = {
            loading: { role: "status", name: "Loading" },
            empty: { role: "region", name: "Nothing here" },
            error: { role: "alert", name: "Something went wrong" },
            offline: { role: "status", name: "You are offline" },
            forbidden: { role: "alert", name: "No access" },
          }[state];

          if (state === "loading") {
            const status = root.querySelector("[role=status]") as HTMLElement;
            expect(status).not.toBeNull();
            // The visible label and the spinner's aria-label carry the name.
            expect(status.textContent).toContain(expected.name);
            expect(
              root
                .querySelector("[role=progressbar]")
                ?.getAttribute("aria-label"),
            ).toBe(expected.name);
          } else {
            const region = root.querySelector(
              `[data-variant="${variant}"]`,
            ) as HTMLElement;
            expect(region.getAttribute("role")).toBe(expected.role);
            const labelledBy = region.getAttribute("aria-labelledby");
            expect(labelledBy).toBeTruthy();
            const title = root.querySelector(`#${labelledBy}`) as HTMLElement;
            expect(title.textContent?.trim()).toBe(expected.name);
            expect(title.getAttribute("role")).toBe("heading");
          }
          await expectNoAxeViolations(root);
        });

        it(`${state}: aria-busy is set only while loading`, () => {
          provide((k) => messages[k] ?? k);
          const root = render(state, variant).nativeElement as HTMLElement;
          const busy = root.querySelector("[aria-busy]");
          if (state === "loading") {
            expect(busy?.getAttribute("aria-busy")).toBe("true");
          } else {
            expect(busy).toBeNull();
          }
        });
      }

      for (const state of ["error", "offline"] as const) {
        it(`${state}: retry is a focusable native button that activates from the keyboard`, () => {
          provide((k) => messages[k] ?? k);
          const fixture = render(state, variant, document.body);
          const root = fixture.nativeElement as HTMLElement;
          const button = root.querySelector("button") as HTMLButtonElement;
          expect(button).not.toBeNull();
          expect(button.tagName).toBe("BUTTON");
          expect(button.disabled).toBe(false);
          expect(button.tabIndex).toBeGreaterThanOrEqual(0);
          expect(button.textContent?.trim()).toBe("Try again");

          button.focus();
          expect(document.activeElement).toBe(button);

          // A native button turns Enter and Space into a click. jsdom does not do that
          // translation, so assert the two things we control: nothing cancels those keys,
          // and the click the browser dispatches reaches the retry output.
          for (const key of ["Enter", " "]) {
            const down = new KeyboardEvent("keydown", {
              key,
              bubbles: true,
              cancelable: true,
            });
            const up = new KeyboardEvent("keyup", {
              key,
              bubbles: true,
              cancelable: true,
            });
            button.dispatchEvent(down);
            button.dispatchEvent(up);
            expect(down.defaultPrevented).toBe(false);
            expect(up.defaultPrevented).toBe(false);
            button.click();
          }
          expect(fixture.componentInstance.retries).toBe(2);
        });
      }
    });
  }

  it("retry has a visible focus style from tokens and a target of at least 24px", () => {
    provide((k) => messages[k] ?? k);
    render("error", "card", document.body);
    const css = styleText();
    const focus = /\.pl-button(?:\[[^\]]*\])*:focus-visible\s*\{([^}]*)\}/.exec(
      css,
    );
    expect(focus).not.toBeNull();
    expect(focus?.[1]).toMatch(
      /outline:\s*2px solid var\(--pl-color-focus-ring\)/,
    );
    const base = /\.pl-button(?:\[[^\]]*\])*\s*\{([^}]*)\}/.exec(css);
    for (const prop of ["min-block-size", "min-inline-size"]) {
      const m = new RegExp(`${prop}:\\s*(\\d+)px`).exec(base?.[1] ?? "");
      expect(m, `${prop} defined on .pl-button`).not.toBeNull();
      expect(Number(m?.[1])).toBeGreaterThanOrEqual(24);
    }
  });

  it("state layout styles contain no clipping, fixed height or nowrap", () => {
    provide((k) => messages[k] ?? k);
    render("empty", "card", document.body);
    const layout = /\.pl-state[^{]*\{[^}]*\}/g;
    const rules = (styleText().match(layout) ?? []).join("\n");
    expect(rules).not.toMatch(
      /overflow:\s*hidden|white-space:\s*nowrap|[^-]height:\s*\d/,
    );
  });

  for (const variant of VARIANTS) {
    for (const state of STATES) {
      it(`pseudo-locale en-XA (40% expansion): ${state} in a ${variant} lays out without clipping`, async () => {
        provide((k) => pseudo(messages[k] ?? k));
        let fixture: ReturnType<typeof render> | undefined;
        const result = await expectNoClippingUnderPseudoLocale(async (host) => {
          fixture = render(state, variant, host);
          await fixture.whenStable();
        });
        const text = fixture?.nativeElement.textContent ?? "";
        expect(text).toContain("[");
        expect(text).toContain("~");
        // jsdom performs no layout, so only the style-based check ran. Be explicit.
        expect(result.measured).toBe(false);
      });
    }
  }
});
