import { ChangeDetectionStrategy, Component, inject } from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import { RouterLink } from "@angular/router";
import { TranslocoService } from "@jsverse/transloco";
import { hasRole } from "@pantryloop/frontend/core/permissions";
import type { RequestContext } from "@pantryloop/frontend/shared/models";
import {
  catchError,
  combineLatest,
  distinctUntilChanged,
  map,
  of,
  switchMap,
  type Observable,
} from "rxjs";
import { injectFeatureRoutes } from "./feature-route-config.ts";
import { buildNavigation } from "./shell-navigation.ts";
import { SHELL_SESSION } from "./shell-session.ts";
import { translateKey } from "./shell-text.ts";

/** Role group that picks the home page text. `default` covers no session and no known role. */
export type HomeAudience = "admin" | "donor" | "ngo" | "delivery" | "default";

/** Role group of a context. Display only: it picks wording and never grants anything. */
export function homeAudience(context: RequestContext | null): HomeAudience {
  if (hasRole(context, "PLATFORM_ADMIN")) return "admin";
  if (hasRole(context, ["DONOR_ADMIN", "DONOR_STAFF"])) return "donor";
  if (hasRole(context, ["NGO_ADMIN", "NGO_STAFF"])) return "ngo";
  if (hasRole(context, ["DELIVERY_ADMIN", "DELIVERY_OPERATOR"])) {
    return "delivery";
  }
  return "default";
}

interface HomeText {
  readonly heading: string;
  readonly description: string;
}

interface HomeLink {
  readonly path: string;
  readonly label: string;
}

/**
 * Home page (Requirement 6.2). Reads the context from the `SHELL_SESSION` port and fetches no data.
 * It shows a role-specific heading and description, then links to the registered feature areas the
 * session may see, or states that no modules are enabled yet. Headings start at `h2`: the Shell owns
 * the `h1`. Links only mirror the navigation. Route guards and the backend decide access.
 */
@Component({
  selector: "pl-home-page",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink],
  template: `
    <section class="pl-home">
      <h2 class="pl-home__heading">{{ text().heading }}</h2>
      <p class="pl-home__description">{{ text().description }}</p>
      @if (links().length > 0) {
        <h3 class="pl-home__areas-heading">{{ areasHeading() }}</h3>
        <ul class="pl-home__links">
          @for (link of links(); track link.path) {
            <li>
              <a class="pl-home__link" [routerLink]="'/' + link.path">{{
                link.label
              }}</a>
            </li>
          }
        </ul>
      } @else {
        <p class="pl-home__empty">{{ noModules() }}</p>
      }
    </section>
  `,
  styles: `
    :host {
      display: block;
      color: var(--pl-color-text);
      font-family: var(--pl-font-family-base);
    }
    .pl-home {
      max-inline-size: 40rem;
    }
    .pl-home__heading {
      margin: 0 0 var(--pl-space-2);
      font-size: var(--pl-font-size-lg);
      line-height: var(--pl-line-height-tight);
    }
    .pl-home__description {
      margin: 0 0 var(--pl-space-4);
      color: var(--pl-color-text-muted);
    }
    .pl-home__areas-heading {
      margin: 0 0 var(--pl-space-2);
      font-size: var(--pl-font-size-md);
    }
    .pl-home__links {
      margin: 0;
      padding: 0;
      list-style: none;
      display: grid;
      gap: var(--pl-space-2);
    }
    .pl-home__link {
      display: inline-flex;
      align-items: center;
      min-block-size: 24px;
      color: var(--pl-color-primary);
    }
    .pl-home__link:focus-visible {
      outline: 2px solid var(--pl-color-focus-ring);
      outline-offset: 2px;
    }
    .pl-home__empty {
      margin: 0;
    }
  `,
})
export class HomePageComponent {
  private readonly session = inject(SHELL_SESSION);
  private readonly transloco = inject(TranslocoService);
  private readonly features = injectFeatureRoutes();

  protected readonly text = toSignal(
    this.session.context.pipe(
      map(homeAudience),
      distinctUntilChanged(),
      switchMap((audience) => this.textFor(audience)),
    ),
    { initialValue: { heading: "", description: "" } satisfies HomeText },
  );

  protected readonly links = toSignal(
    this.session.context.pipe(
      map((context) => buildNavigation(this.features, context)),
      switchMap((configs) =>
        configs.length === 0
          ? of<readonly HomeLink[]>([])
          : combineLatest(
              configs.map((config) =>
                translateKey(this.transloco, config.navLabelKey).pipe(
                  map((label): HomeLink => ({
                    path: config.path,
                    label: label ?? config.navLabelKey,
                  })),
                ),
              ),
            ),
      ),
    ),
    { initialValue: [] as readonly HomeLink[] },
  );

  protected readonly areasHeading = this.shellText(
    this.transloco.selectTranslate("homeAreasHeading", {}, { scope: "shell" }),
    "shell.homeAreasHeading",
  );
  protected readonly noModules = this.shellText(
    this.transloco.selectTranslate("homeNoModules", {}, { scope: "shell" }),
    "shell.homeNoModules",
  );

  /** One literal key pair per role group, so the key checker can see every key. */
  private textFor(audience: HomeAudience): Observable<HomeText> {
    const pick = (
      heading: Observable<string>,
      description: Observable<string>,
      name: string,
    ): Observable<HomeText> =>
      combineLatest([
        heading.pipe(catchError(() => of(`shell.homeHeading${name}`))),
        description.pipe(catchError(() => of(`shell.homeDescription${name}`))),
      ]).pipe(map(([h, d]) => ({ heading: h, description: d })));
    const t = this.transloco;
    switch (audience) {
      case "admin":
        return pick(
          t.selectTranslate("homeHeadingAdmin", {}, { scope: "shell" }),
          t.selectTranslate("homeDescriptionAdmin", {}, { scope: "shell" }),
          "Admin",
        );
      case "donor":
        return pick(
          t.selectTranslate("homeHeadingDonor", {}, { scope: "shell" }),
          t.selectTranslate("homeDescriptionDonor", {}, { scope: "shell" }),
          "Donor",
        );
      case "ngo":
        return pick(
          t.selectTranslate("homeHeadingNgo", {}, { scope: "shell" }),
          t.selectTranslate("homeDescriptionNgo", {}, { scope: "shell" }),
          "Ngo",
        );
      case "delivery":
        return pick(
          t.selectTranslate("homeHeadingDelivery", {}, { scope: "shell" }),
          t.selectTranslate("homeDescriptionDelivery", {}, { scope: "shell" }),
          "Delivery",
        );
      case "default":
        return pick(
          t.selectTranslate("homeHeadingDefault", {}, { scope: "shell" }),
          t.selectTranslate("homeDescriptionDefault", {}, { scope: "shell" }),
          "Default",
        );
    }
  }

  private shellText(source: Observable<string>, fallback: string) {
    return toSignal(source.pipe(catchError(() => of(fallback))), {
      initialValue: "",
    });
  }
}
