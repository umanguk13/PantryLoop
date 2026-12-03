import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  DestroyRef,
  ElementRef,
  inject,
} from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import { ReactiveFormsModule } from "@angular/forms";
import {
  Router,
  RouterLink,
  RouterLinkActive,
  RouterOutlet,
} from "@angular/router";
import { TranslocoPipe, TranslocoService } from "@jsverse/transloco";
import { combineLatest } from "rxjs";
import { registerSessionScoped } from "@pantryloop/frontend/core/auth";
import {
  FieldControlDirective,
  FormFieldComponent,
  focusFirstInvalid,
  zodObjectToForm,
} from "@pantryloop/frontend/shared/forms";
import { ButtonComponent } from "@pantryloop/frontend/shared/ui";
import { invitationCodeSchema, type Registration } from "./organization-api.ts";
import { OrganizationFormComponent } from "./organization-form.component.ts";
import { OrganizationStore } from "./organization-store.ts";

@Component({
  standalone: true,
  selector: "pl-organization-workspace",
  imports: [
    RouterLink,
    RouterLinkActive,
    RouterOutlet,
    TranslocoPipe,
    ButtonComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (ready()) {
      <nav [attr.aria-label]="'organization.navigation' | transloco">
        <a
          routerLink="./"
          routerLinkActive="current"
          [routerLinkActiveOptions]="{ exact: true }"
          >{{ "organization.dashboard" | transloco }}</a
        >
        <a routerLink="register" routerLinkActive="current">{{
          "organization.register" | transloco
        }}</a>
        <a routerLink="profile" routerLinkActive="current">{{
          "organization.profile" | transloco
        }}</a>
        <a routerLink="members" routerLinkActive="current">{{
          "organization.members" | transloco
        }}</a>
        @if (store.canEdit()) {
          <a routerLink="invitations" routerLinkActive="current">{{
            "organization.invitations" | transloco
          }}</a>
          <a routerLink="verification" routerLinkActive="current">{{
            "organization.verificationTitle" | transloco
          }}</a>
        }
        @if (store.context()?.platformRoles?.includes("PLATFORM_ADMIN")) {
          <a routerLink="review" routerLinkActive="current">{{
            "organization.reviewQueue" | transloco
          }}</a>
        }
        @if (store.profile(); as profile) {
          @if (profile.organizationType !== "DONOR") {
            <a routerLink="service-areas" routerLinkActive="current">{{
              "organization.serviceAreas" | transloco
            }}</a>
          }
        }
      </nav>
      @if (store.error(); as error) {
        <div role="alert">
          <p>
            {{ error.i18nKey | transloco }} <code>{{ error.code }}</code>
          </p>
          @if (error.correlationId) {
            <p>
              {{ "ui.state.error.supportReference" | transloco }}:
              {{ error.correlationId }}
            </p>
          }
          <pl-button
            variant="secondary"
            [disabled]="store.loading() || store.guard.pending()"
            (click)="store.load()"
            >{{ "ui.state.retry" | transloco }}</pl-button
          >
        </div>
      }
      @if (store.notice()) {
        <p role="status">{{ "organization.saved" | transloco }}</p>
      }
      @if (store.loading()) {
        <p role="status">{{ "ui.state.loading.label" | transloco }}</p>
      }
      <router-outlet />
    }
  `,
  styles: `
    :host {
      display: block;
      max-inline-size: 64rem;
      overflow-wrap: anywhere;
    }
    nav {
      display: flex;
      flex-wrap: wrap;
      gap: var(--pl-space-4);
      margin-block-end: var(--pl-space-6);
    }
    a {
      color: var(--pl-color-primary);
      padding-block: var(--pl-space-2);
    }
    a:focus-visible {
      outline: 2px solid var(--pl-color-focus-ring);
      outline-offset: 2px;
    }
    .current {
      font-weight: var(--pl-font-weight-bold);
    }
  `,
})
export class OrganizationWorkspaceComponent {
  protected readonly store = inject(OrganizationStore);
  private readonly i18n = inject(TranslocoService);
  private readonly translated = toSignal(
    combineLatest([
      this.i18n.selectTranslate("dashboard", {}, { scope: "organization" }),
      this.i18n.selectTranslate("state.error.title", {}, { scope: "ui" }),
    ]),
  );
  protected readonly ready = () => this.translated() !== undefined;
}

@Component({
  standalone: true,
  imports: [
    RouterLink,
    TranslocoPipe,
    ButtonComponent,
    ReactiveFormsModule,
    FormFieldComponent,
    FieldControlDirective,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2>{{ "organization.dashboard" | transloco }}</h2>
    @if (store.listLoaded() && store.organizations().length === 0) {
      <p>{{ "organization.empty" | transloco }}</p>
    }
    <ul>
      @for (org of store.organizations(); track org.id) {
        <li>
          <h3>{{ org.displayName ?? org.id }}</h3>
          <p>
            {{ "shell.organizationType" + org.organizationType | transloco }} -
            {{ "organization.status" + org.status | transloco }} -
            {{ "shell.roleLabel" + org.role | transloco }}
          </p>
          @if (store.context()?.activeOrganizationId === org.id) {
            <a routerLink="profile">{{ "organization.profile" | transloco }}</a>
          } @else {
            <pl-button
              variant="secondary"
              [disabled]="store.guard.pending()"
              (click)="store.activate(org.id)"
              >{{ "organization.activate" | transloco }}</pl-button
            >
          }
        </li>
      }
    </ul>
    <h2>{{ "organization.acceptInvitation" | transloco }}</h2>
    <form [formGroup]="form" (ngSubmit)="accept()" novalidate>
      <pl-form-field
        controlId="invitation-code"
        labelKey="organization.code"
        [required]="true"
        [control]="code"
      >
        <input
          plFieldControl
          [formControl]="code"
          [readOnly]="store.guard.pending()"
          autocomplete="off"
          maxlength="256"
        />
      </pl-form-field>
      <pl-button type="submit" [disabled]="store.guard.pending()">{{
        "organization.acceptInvitation" | transloco
      }}</pl-button>
    </form>
  `,
  styles: `
    li {
      margin-block-end: var(--pl-space-4);
    }
    input {
      box-sizing: border-box;
      inline-size: 100%;
      max-inline-size: 30rem;
      min-block-size: 2.75rem;
      font: inherit;
    }
  `,
})
export class OrganizationDashboardComponent {
  protected readonly store = inject(OrganizationStore);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly cdr = inject(ChangeDetectorRef);
  protected readonly form = zodObjectToForm(invitationCodeSchema, { code: "" })
    .form;
  protected get code() {
    const code = this.form.controls["code"];
    if (code === undefined) throw new Error("Missing invitation code control");
    return code;
  }
  constructor() {
    registerSessionScoped("organization.invitation-form", () =>
      this.form.reset({ code: "" }),
    );
    inject(DestroyRef).onDestroy(() => this.form.reset({ code: "" }));
  }
  protected async accept(): Promise<void> {
    if (this.store.guard.pending()) return;
    const result = invitationCodeSchema.safeParse(this.form.getRawValue());
    if (!result.success) {
      this.form.markAllAsTouched();
      this.cdr.detectChanges();
      focusFirstInvalid(this.host.nativeElement);
      return;
    }
    this.form.reset({ code: "" });
    await this.store.accept(result.data.code);
  }
}

@Component({
  standalone: true,
  imports: [OrganizationFormComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<pl-organization-form
    [pending]="store.guard.pending()"
    (submitted)="register($event)"
  />`,
})
export class OrganizationRegistrationComponent {
  protected readonly store = inject(OrganizationStore);
  private readonly router = inject(Router);
  protected async register(value: Registration): Promise<void> {
    if (await this.store.register(value))
      await this.router.navigateByUrl("/organizations");
  }
}

@Component({
  standalone: true,
  imports: [TranslocoPipe, OrganizationFormComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2>{{ "organization.profile" | transloco }}</h2>
    @if (store.profile(); as profile) {
      <h3>{{ profile.displayName }}</h3>
      <p>{{ "organization.status" + profile.status | transloco }}</p>
      <dl>
        @if (profile.legalName) {
          <dt>{{ "organization.legalName" | transloco }}</dt>
          <dd>{{ profile.legalName }}</dd>
        }
        <dt>{{ "organization.publicLabel" | transloco }}</dt>
        <dd>{{ profile.publicLabel }}</dd>
        <dt>{{ "organization.description" | transloco }}</dt>
        <dd>{{ profile.description }}</dd>
      </dl>
      @if (store.canEdit()) {
        <pl-organization-form
          [editing]="true"
          [profile]="profile"
          [pending]="store.guard.pending()"
          (submitted)="store.update($event)"
        />
      } @else {
        <p>{{ "organization.readOnly" | transloco }}</p>
      }
    } @else {
      <p>{{ "organization.selectOrganization" | transloco }}</p>
    }
  `,
})
export class OrganizationProfileComponent {
  protected readonly store = inject(OrganizationStore);
}

@Component({
  standalone: true,
  imports: [TranslocoPipe, ButtonComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2>{{ "organization.members" | transloco }}</h2>
    @if (!store.profile()) {
      <p>{{ "organization.selectOrganization" | transloco }}</p>
    }
    <ul>
      @for (member of store.members(); track member.membershipId) {
        <li>
          <p>{{ "organization.user" | transloco }}: {{ member.userId }}</p>
          <p>{{ "shell.roleLabel" + member.role | transloco }}</p>
          @if (store.canEdit()) {
            <label [for]="'role-' + member.membershipId">{{
              "organization.role" | transloco
            }}</label>
            <select
              #role
              [id]="'role-' + member.membershipId"
              [value]="member.role"
              [disabled]="store.guard.pending()"
            >
              @for (option of store.roles(); track option) {
                <option [value]="option">
                  {{ "shell.roleLabel" + option | transloco }}
                </option>
              }
            </select>
            <pl-button
              variant="secondary"
              [disabled]="store.guard.pending()"
              (click)="store.changeRole(member.membershipId, role.value)"
              >{{ "organization.changeRole" | transloco }}</pl-button
            >
            @if (confirmingRemoval === member.membershipId) {
              <p>{{ "organization.confirmRemoval" | transloco }}</p>
              <pl-button
                [disabled]="store.guard.pending()"
                (click)="remove(member.membershipId)"
                >{{ "organization.confirm" | transloco }}</pl-button
              >
              <pl-button
                variant="text"
                [disabled]="store.guard.pending()"
                (click)="confirmingRemoval = null"
                >{{ "organization.cancel" | transloco }}</pl-button
              >
            } @else {
              <pl-button
                variant="text"
                [disabled]="store.guard.pending()"
                (click)="confirmingRemoval = member.membershipId"
                >{{ "organization.removeMember" | transloco }}</pl-button
              >
            }
          }
        </li>
      }
    </ul>
    <p>{{ "organization.roleProtection" | transloco }}</p>
    @if (store.profile(); as profile) {
      @if (profile.status !== "SUSPENDED") {
        @if (confirmingLeave) {
          <p>{{ "organization.confirmLeave" | transloco }}</p>
          <pl-button [disabled]="store.guard.pending()" (click)="leave()">{{
            "organization.confirm" | transloco
          }}</pl-button>
          <pl-button
            variant="text"
            [disabled]="store.guard.pending()"
            (click)="confirmingLeave = false"
            >{{ "organization.cancel" | transloco }}</pl-button
          >
        } @else {
          <pl-button
            variant="text"
            [disabled]="store.guard.pending()"
            (click)="confirmingLeave = true"
            >{{ "organization.leave" | transloco }}</pl-button
          >
        }
      }
    }
  `,
  styles: `
    li {
      margin-block-end: var(--pl-space-6);
    }
    select {
      max-inline-size: 100%;
      min-block-size: 2.75rem;
      font: inherit;
      margin-inline: var(--pl-space-2);
    }
  `,
})
export class OrganizationMembersComponent {
  protected readonly store = inject(OrganizationStore);
  protected confirmingRemoval: string | null = null;
  protected confirmingLeave = false;
  protected async remove(id: string): Promise<void> {
    await this.store.removeMember(id);
    this.confirmingRemoval = null;
  }
  protected async leave(): Promise<void> {
    await this.store.leave();
    this.confirmingLeave = false;
  }
}

@Component({
  standalone: true,
  imports: [TranslocoPipe, ButtonComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2>{{ "organization.invitations" | transloco }}</h2>
    @if (store.canEdit()) {
      <label for="invite-role">{{ "organization.role" | transloco }}</label>
      <select #role id="invite-role" [disabled]="store.guard.pending()">
        @for (option of store.roles(); track option) {
          <option [value]="option">
            {{ "shell.roleLabel" + option | transloco }}
          </option>
        }
      </select>
      <pl-button
        [disabled]="store.guard.pending()"
        (click)="store.invite(role.value)"
        >{{ "organization.createInvitation" | transloco }}</pl-button
      >
      @if (store.invitationCode(); as code) {
        <div role="status">
          <p>{{ "organization.codeOnce" | transloco }}</p>
          <output>{{ code }}</output>
          <pl-button variant="text" (click)="store.invitationCode.set(null)">{{
            "organization.dismissCode" | transloco
          }}</pl-button>
        </div>
      }
      @if (!store.loading() && store.invitations().length === 0) {
        <p>{{ "organization.noInvitations" | transloco }}</p>
      }
      <ul>
        @for (
          invitation of store.invitations();
          track invitation.invitationId
        ) {
          <li>
            {{ "shell.roleLabel" + invitation.role | transloco }} -
            {{ "organization.invitation" + invitation.status | transloco }} -
            {{ "organization.expires" | transloco }}: {{ invitation.expiresAt }}
            @if (invitation.status === "PENDING") {
              @if (confirmingRevoke === invitation.invitationId) {
                <p>{{ "organization.confirmRevoke" | transloco }}</p>
                <pl-button
                  [disabled]="store.guard.pending()"
                  (click)="revoke(invitation.invitationId)"
                  >{{ "organization.confirm" | transloco }}</pl-button
                >
                <pl-button
                  variant="text"
                  [disabled]="store.guard.pending()"
                  (click)="confirmingRevoke = null"
                  >{{ "organization.cancel" | transloco }}</pl-button
                >
              } @else {
                <pl-button
                  variant="text"
                  [disabled]="store.guard.pending()"
                  (click)="confirmingRevoke = invitation.invitationId"
                  >{{ "organization.revoke" | transloco }}</pl-button
                >
              }
            }
          </li>
        }
      </ul>
    } @else {
      <p>{{ "organization.adminOnly" | transloco }}</p>
    }
  `,
  styles: `
    select {
      max-inline-size: 100%;
      min-block-size: 2.75rem;
      font: inherit;
      margin-inline: var(--pl-space-2);
    }
    output {
      display: block;
      overflow-wrap: anywhere;
    }
  `,
})
export class OrganizationInvitationsComponent {
  protected readonly store = inject(OrganizationStore);
  protected confirmingRevoke: string | null = null;
  protected async revoke(id: string): Promise<void> {
    await this.store.revoke(id);
    this.confirmingRevoke = null;
  }
  constructor() {
    inject(DestroyRef).onDestroy(() => this.store.invitationCode.set(null));
  }
}

// i18n-used: organization.statusPENDING, organization.statusVERIFIED, organization.statusREJECTED, organization.statusSUSPENDED
// i18n-used: organization.invitationPENDING, organization.invitationACCEPTED, organization.invitationREVOKED, organization.invitationEXPIRED
// i18n-used: organization.code
