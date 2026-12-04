import { ChangeDetectionStrategy, Component, inject } from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import { RouterLink } from "@angular/router";
import { TranslocoService } from "@jsverse/transloco";
import { catchError, of } from "rxjs";

/**
 * Page for every unknown URL (Requirement 6.4).
 *
 * The output is the same for every URL. The component reads neither the URL nor the session, so it
 * cannot tell an absent resource from a restricted one, and it never echoes the requested path. It
 * offers one link to the home page. Headings start at `h2` because the Shell owns the `h1`.
 */
@Component({
  selector: "pl-not-found-page",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink],
  template: `
    <section class="pl-not-found">
      <h2 class="pl-not-found__heading">{{ heading() }}</h2>
      <p class="pl-not-found__description">{{ description() }}</p>
      <a class="pl-not-found__link" routerLink="/">{{ homeLink() }}</a>
    </section>
  `,
  styles: `
    :host {
      display: block;
      color: var(--pl-color-text);
      font-family: var(--pl-font-family-base);
    }
    .pl-not-found {
      max-inline-size: 40rem;
    }
    .pl-not-found__heading {
      margin: 0 0 var(--pl-space-2);
      font-size: var(--pl-font-size-lg);
      line-height: var(--pl-line-height-tight);
    }
    .pl-not-found__description {
      margin: 0 0 var(--pl-space-4);
      color: var(--pl-color-text-muted);
    }
    .pl-not-found__link {
      display: inline-flex;
      align-items: center;
      min-block-size: 24px;
      color: var(--pl-color-primary);
    }
    .pl-not-found__link:focus-visible {
      outline: 2px solid var(--pl-color-focus-ring);
      outline-offset: 2px;
    }
  `,
})
export class NotFoundPageComponent {
  private readonly transloco = inject(TranslocoService);

  protected readonly heading = toSignal(
    this.transloco
      .selectTranslate("notFoundHeading", {}, { scope: "shell" })
      .pipe(catchError(() => of("shell.notFoundHeading"))),
    { initialValue: "" },
  );
  protected readonly description = toSignal(
    this.transloco
      .selectTranslate("notFoundDescription", {}, { scope: "shell" })
      .pipe(catchError(() => of("shell.notFoundDescription"))),
    { initialValue: "" },
  );
  protected readonly homeLink = toSignal(
    this.transloco
      .selectTranslate("notFoundHomeLink", {}, { scope: "shell" })
      .pipe(catchError(() => of("shell.notFoundHomeLink"))),
    { initialValue: "" },
  );
}
