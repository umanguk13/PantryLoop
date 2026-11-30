// Validates: Requirements 6.4, 10.2
// Two-case non-disclosure comparison inside the Shell. A resource of another organization and a
// resource that does not exist must look the same to the user. core/auth non-disclosure.test.ts
// established that the contract (integration contract section 7) answers both with 403 FORBIDDEN.
// Here the same shared mock gateway answers, and the Shell renders the shared/ui
// ForbiddenStateComponent from that answer. The unknown-URL not-found route is also checked.
import "./test-setup.ts";
import {
  Component,
  InjectionToken,
  inject,
  type Provider,
} from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { ActivatedRoute, type Routes } from "@angular/router";
import {
  ERROR_FIXTURES,
  createMockGateway,
  type MockGateway,
  type StableErrorCode,
} from "@pantryloop/frontend/shared/testing";
import {
  FORBIDDEN_DESCRIPTION_KEY,
  FORBIDDEN_TITLE_KEY,
  ForbiddenStateComponent,
  UI_TRANSLATE,
} from "@pantryloop/frontend/shared/ui";
import { afterEach, beforeAll, describe, expect, test } from "vitest";
import { initAngularTestEnvironment } from "./test-setup.ts";
import { NotFoundPageComponent } from "./not-found-page.component.ts";
import {
  PageComponent,
  featureCatalog,
  go,
  heading,
  live,
  parseCatalog,
  SHELL_EN,
  setupShell,
  uiText,
  type ShellSetup,
} from "./shell-test-harness.ts";

const OTHER_ORG_ID = "res-7f3a-owned-by-org-2";
const MISSING_ID = "res-0000-never-created";

const GATEWAY = new InjectionToken<MockGateway>("TEST_GATEWAY");

/** Stands in for a feature page: asks the gateway for one resource and renders what comes back. */
@Component({
  standalone: true,
  imports: [ForbiddenStateComponent, NotFoundPageComponent],
  template: `
    @switch (outcome) {
      @case ("forbidden") {
        <pl-forbidden-state />
      }
      @case ("notFound") {
        <pl-not-found-page />
      }
      @default {
        <p class="pl-test-resource">resource</p>
      }
    }
  `,
})
class ResourcePageComponent {
  private readonly id =
    inject(ActivatedRoute).snapshot.paramMap.get("id") ?? "";
  protected readonly outcome: "forbidden" | "notFound" | "ok" = (():
    "forbidden" | "notFound" | "ok" => {
    const reply = inject(GATEWAY).handle({
      method: "GET",
      path: `/api/v1/reservations/${this.id}`,
      headers: { authorization: "Bearer test-token" },
    });
    if (reply.status === 403) return "forbidden";
    return reply.status === 404 ? "notFound" : "ok";
  })();
}

const ROUTES: Routes = [
  { path: "", component: PageComponent, data: { titleKey: "shell.appName" } },
  {
    path: "reservations/:id",
    component: ResourcePageComponent,
    data: { titleKey: "reservations.title" },
  },
  {
    path: "**",
    component: NotFoundPageComponent,
    data: { titleKey: "shell.notFoundTitle" },
  },
];

const catalogs = {
  "reservations/en": featureCatalog("Reservation", "Reservations"),
};

/** Translates `ui.*` keys from the real `ui` catalog, as the app composition root does. */
const uiTranslate: Provider = {
  provide: UI_TRANSLATE,
  useValue: (key: string): string => uiText(key.replace(/^ui\./, "")),
};

/** Words that would reveal existence, ownership or another tenant (same list as core/auth). */
const DISCLOSING =
  /exist|not found|missing|no such|belong|owner|owned|another|other organi|tenant|member/i;
/** Words a not-found page must not use, because they would hint at a restriction. */
const RESTRICTION_HINT =
  /permission|access|forbidden|restricted|organi|denied/i;

const normalize = (html: string): string =>
  html
    .replace(/pl-state-\d+/g, "pl-state-N")
    .replace(/\s(_ngcontent|_nghost)-[\w-]+=""/g, "")
    .replace(/\sng-reflect-[\w-]+="[^"]*"/g, "")
    .replace(/\sng-version="[^"]*"/g, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\s+/g, " ")
    .trim();

/** Everything a user can perceive in the Shell, except the address bar. */
interface Perceived {
  readonly documentTitle: string;
  readonly h1: string;
  readonly h1Focused: boolean;
  readonly announcement: string;
  readonly chrome: string;
  readonly main: string;
  readonly text: string;
}

function perceive(s: ShellSetup): Perceived {
  const main = s.root.querySelector("main") as HTMLElement;
  return {
    documentTitle: document.title,
    h1: heading(s.root).textContent?.trim() ?? "",
    h1Focused: document.activeElement === heading(s.root),
    announcement: live(s.root),
    chrome: normalize(
      `${s.root.querySelector("header")?.innerHTML ?? ""}${s.root.querySelector("nav")?.innerHTML ?? ""}`,
    ),
    main: normalize(main.innerHTML),
    text: (main.textContent ?? "").replace(/\s+/g, " ").trim(),
  };
}

/** Fresh Shell, one failed read answered with `code`, then the Shell is read as the user sees it. */
async function readResource(
  id: string,
  code: StableErrorCode,
): Promise<{ readonly seen: Perceived; readonly url: string }> {
  const gateway = createMockGateway();
  const s = await setupShell({
    routes: ROUTES,
    catalogs,
    extraProviders: [{ provide: GATEWAY, useValue: gateway }, uiTranslate],
  });
  await go(s, "/");
  gateway.failNext(code);
  await go(s, `/reservations/${id}`);
  const result = { seen: perceive(s), url: s.router.url };
  TestBed.resetTestingModule();
  document.title = "";
  return result;
}

describe("a resource of another organization and a missing resource look the same (Requirements 6.4, 10.2)", () => {
  beforeAll(() => {
    initAngularTestEnvironment();
  });
  afterEach(() => {
    TestBed.resetTestingModule();
    document.title = "";
  });

  test("the contract answers both with the same FORBIDDEN response (cross-check with core/auth)", () => {
    const gateway = createMockGateway();
    gateway.failNext("FORBIDDEN");
    const otherOrg = gateway.handle({
      method: "GET",
      path: `/api/v1/reservations/${OTHER_ORG_ID}`,
    });
    gateway.failNext("FORBIDDEN");
    const missing = gateway.handle({
      method: "GET",
      path: `/api/v1/reservations/${MISSING_ID}`,
    });
    expect(otherOrg).toEqual(missing);
    expect(otherOrg.status).toBe(403);
    expect(otherOrg).toEqual(ERROR_FIXTURES.FORBIDDEN.response);
    expect(JSON.stringify(otherOrg)).not.toMatch(DISCLOSING);
  });

  test("the Shell shows identical output for both: title, h1, focus, announcement, chrome and content", async () => {
    const otherOrg = await readResource(OTHER_ORG_ID, "FORBIDDEN");
    const missing = await readResource(MISSING_ID, "FORBIDDEN");

    expect(otherOrg.seen).toEqual(missing.seen);
    // Only the address the user typed differs, and it is theirs.
    expect(otherOrg.url).not.toBe(missing.url);

    const { seen } = otherOrg;
    expect(seen.documentTitle).toBe("Reservation | PantryLoop");
    expect(seen.h1).toBe("Reservation");
    expect(seen.h1Focused).toBe(true);
    expect(seen.announcement).toBe("Reservation");
    expect(seen.main).toContain('role="alert"');
    // `main` holds the Shell h1 followed by the forbidden state.
    expect(seen.text).toBe(
      `${seen.h1} ${uiText("state.forbidden.title")} ${uiText("state.forbidden.description")}`,
    );
    expect(uiText("state.forbidden.title")).toBeTruthy();
    expect(FORBIDDEN_TITLE_KEY).toBe("ui.state.forbidden.title");
    expect(FORBIDDEN_DESCRIPTION_KEY).toBe("ui.state.forbidden.description");
  });

  test("nothing the user can perceive names the resource or hints at existence or ownership", async () => {
    for (const id of [OTHER_ORG_ID, MISSING_ID]) {
      const { seen } = await readResource(id, "FORBIDDEN");
      const everything = JSON.stringify(seen);
      expect(everything).not.toContain("res-");
      expect(everything).not.toContain(id);
      expect(
        `${seen.text} ${seen.documentTitle} ${seen.announcement}`,
      ).not.toMatch(DISCLOSING);
    }
  });

  test("the comparison can tell cases apart: a 404 for one of them would be visible", async () => {
    const forbidden = await readResource(OTHER_ORG_ID, "FORBIDDEN");
    const notFound = await readResource(MISSING_ID, "NOT_FOUND");
    expect(notFound.seen).not.toEqual(forbidden.seen);
    expect(notFound.seen.main).not.toContain('role="alert"');
    expect(notFound.seen.text).toContain(
      parseCatalog(SHELL_EN)["notFoundHeading"],
    );
  });
});

describe("the unknown-URL not-found route never reveals anything (Requirement 6.4)", () => {
  beforeAll(() => {
    initAngularTestEnvironment();
  });
  afterEach(() => {
    TestBed.resetTestingModule();
    document.title = "";
  });

  test("any unknown URL gives the same Shell output, and the text hints at no restriction", async () => {
    const gateway = createMockGateway();
    const s = await setupShell({
      routes: ROUTES,
      catalogs,
      extraProviders: [{ provide: GATEWAY, useValue: gateway }, uiTranslate],
    });
    await go(s, "/");
    const outputs: Perceived[] = [];
    for (const url of [
      "/does-not-exist",
      `/admin/organizations/${OTHER_ORG_ID}/members`,
      "/reservations/a/b/c",
    ]) {
      await go(s, url);
      outputs.push(perceive(s));
    }
    // The first and later unknown URLs differ only in the URL, which is not part of `Perceived`.
    expect(new Set(outputs.map((o) => JSON.stringify(o))).size).toBe(1);
    const [seen] = outputs;
    expect(seen?.h1Focused).toBe(true);
    expect(seen?.text).not.toMatch(RESTRICTION_HINT);
    expect(JSON.stringify(seen)).not.toContain(OTHER_ORG_ID);
    expect(gateway.requests).toHaveLength(0);
  });

  test("the not-found text and the forbidden text are different, fixed messages", () => {
    const shell = parseCatalog(SHELL_EN) as Record<string, string>;
    const notFound = `${shell["notFoundHeading"]} ${shell["notFoundDescription"]}`;
    const forbidden = `${uiText("state.forbidden.title")} ${uiText("state.forbidden.description")}`;
    expect(notFound).not.toMatch(RESTRICTION_HINT);
    expect(forbidden).not.toMatch(DISCLOSING);
    expect(notFound).not.toBe(forbidden);
  });
});
