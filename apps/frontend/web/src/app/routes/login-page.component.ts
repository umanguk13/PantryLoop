import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ElementRef,
  inject,
  signal,
} from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import { ReactiveFormsModule, type FormControl } from "@angular/forms";
import { Router } from "@angular/router";
import { TranslocoService } from "@jsverse/transloco";
import {
  AUTH_ADAPTER,
  AUTH_ROUTES,
  ReturnRouteStore,
} from "@pantryloop/frontend/core/auth";
import {
  FORM_TRANSLATE,
  FieldControlDirective,
  FormFieldComponent,
  SubmitGuard,
  focusFirstInvalid,
  zodObjectToForm,
} from "@pantryloop/frontend/shared/forms";
import { ButtonComponent } from "@pantryloop/frontend/shared/ui";
import { catchError, of, scan } from "rxjs";
import { z } from "zod";

// Keys reached through variables (schema messages, failure codes, field labels) are invisible to
// the key checker, so they are declared here.
// i18n-used: auth.login.errors.emailRequired, auth.login.errors.emailInvalid
// i18n-used: auth.login.errors.passwordRequired, auth.login.errors.invalidCredentials
// i18n-used: auth.login.errors.network, auth.login.errors.unexpected
// i18n-used: auth.login.email, auth.login.password

const EMAIL_REQUIRED = "auth.login.errors.emailRequired";
const EMAIL_INVALID = "auth.login.errors.emailInvalid";
const PASSWORD_REQUIRED = "auth.login.errors.passwordRequired";

/** Schema messages are translation keys. The password is never trimmed or otherwise changed. */
export const loginSchema = z.object({
  email: z
    .string({ error: EMAIL_REQUIRED })
    .trim()
    .min(1, EMAIL_REQUIRED)
    .refine((value) => z.email().safeParse(value).success, EMAIL_INVALID),
  password: z.string({ error: PASSWORD_REQUIRED }).min(1, PASSWORD_REQUIRED),
});

/** Maps a stable adapter failure code to a generic message key. Never shows a server message. */
export function loginFailureKey(code: string): string {
  switch (code) {
    case "INVALID_CREDENTIALS":
      return "auth.login.errors.invalidCredentials";
    case "NETWORK_ERROR":
      return "auth.login.errors.network";
    default:
      return "auth.login.errors.unexpected";
  }
}

/**
 * Sign-in form (Requirements 10.6, 15.1). Built on `shared/forms`. It calls `AuthAdapter.login`
 * and keeps nothing: the password lives only in the form control until submit and is cleared
 * afterwards. Nothing is written to storage, the URL or logs.
 *
 * The password field accepts paste and sets `autocomplete="current-password"` (with
 * `autocomplete="username"` on the email field) so password managers can fill it. The failure
 * message is the same for every credential error, so it does not reveal which part was wrong.
 * The Shell already renders the page heading from the route's `titleKey`.
 */
@Component({
  selector: "pl-login-page",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ReactiveFormsModule,
    FormFieldComponent,
    FieldControlDirective,
    ButtonComponent,
  ],
  template: `
    @if (ready()) {
      <form
        class="pl-login"
        [formGroup]="form"
        (ngSubmit)="submit()"
        novalidate
      >
        @if (failureKey(); as key) {
          <p class="pl-login__failure" id="login-failure" role="alert">
            {{ t(key) }}
          </p>
        }
        <pl-form-field
          controlId="login-email"
          labelKey="auth.login.email"
          [required]="true"
          [control]="emailControl"
        >
          <input
            plFieldControl
            type="email"
            name="email"
            inputmode="email"
            autocomplete="username"
            autocapitalize="none"
            spellcheck="false"
            [formControl]="emailControl"
          />
        </pl-form-field>
        <pl-form-field
          controlId="login-password"
          labelKey="auth.login.password"
          [required]="true"
          [control]="passwordControl"
        >
          <input
            plFieldControl
            type="password"
            name="password"
            autocomplete="current-password"
            [formControl]="passwordControl"
          />
        </pl-form-field>
        <pl-button type="submit" [disabled]="guard.pending()">
          {{
            guard.pending()
              ? t("auth.login.submitting")
              : t("auth.login.submit")
          }}
        </pl-button>
      </form>
    }
  `,
  styles: `
    .pl-login {
      display: flex;
      flex-direction: column;
      gap: var(--pl-space-4);
      max-inline-size: 28rem;
    }
    .pl-login__failure {
      margin: 0;
      color: var(--pl-color-error);
    }
    input {
      box-sizing: border-box;
      inline-size: 100%;
      min-block-size: 2.75rem;
      padding-inline: var(--pl-space-2);
      font: inherit;
    }
    input:focus-visible {
      outline: 2px solid var(--pl-color-focus-ring);
      outline-offset: 2px;
    }
  `,
})
export class LoginPageComponent {
  protected readonly guard = new SubmitGuard();
  private readonly adapter = inject(AUTH_ADAPTER);
  private readonly router = inject(Router);
  private readonly routes = inject(AUTH_ROUTES);
  private readonly returnRoutes = inject(ReturnRouteStore);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly translate = inject(FORM_TRANSLATE);
  private readonly transloco = inject(TranslocoService);

  protected readonly form = zodObjectToForm(loginSchema).form;
  protected readonly emailControl = this.control("email");
  protected readonly passwordControl = this.control("password");
  protected readonly failureKey = signal<string | null>(null);

  /** Counts catalog loads and language changes. Zero until the `auth` catalog has loaded. */
  private readonly revision = toSignal(
    this.transloco.selectTranslate("login.submit", {}, { scope: "auth" }).pipe(
      // A failed download still renders the form, with the keys as text.
      catchError(() => of("")),
      scan((count) => count + 1, 0),
    ),
    { initialValue: 0 },
  );
  protected readonly ready = (): boolean => this.revision() > 0;

  private control(
    name: keyof z.infer<typeof loginSchema>,
  ): FormControl<unknown> {
    const control = this.form.controls[name];
    if (control === undefined) throw new Error(`Missing login control ${name}`);
    return control;
  }

  /** Reads `revision` so text updates when the language changes. */
  protected t(key: string): string {
    this.revision();
    return this.translate(key);
  }

  protected async submit(): Promise<void> {
    const parsed = loginSchema.safeParse(this.form.getRawValue());
    if (!parsed.success) {
      this.form.markAllAsTouched();
      // Render the error state first so the invalid field is findable and described.
      this.cdr.detectChanges();
      focusFirstInvalid(this.host.nativeElement);
      return;
    }
    const outcome = await this.guard.run(() => this.adapter.login(parsed.data));
    if (outcome === undefined) return;
    const result = outcome.value;
    if (result.ok) {
      this.failureKey.set(null);
      this.form.reset();
      await this.router.navigateByUrl(
        this.returnRoutes.consume() ?? this.routes.home,
      );
      return;
    }
    this.failureKey.set(loginFailureKey(result.code));
    // Do not keep the rejected password around. The email stays so the user can retry.
    this.passwordControl.reset(null);
    this.cdr.detectChanges();
    this.host.nativeElement
      .querySelector<HTMLInputElement>("#login-password")
      ?.focus();
  }
}
