import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
  type Signal,
} from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import { TranslocoService } from "@jsverse/transloco";
import type { Membership } from "@pantryloop/frontend/shared/models";
import { combineLatest, map, type Observable } from "rxjs";
import { ActiveOrganizationSwitchService } from "./active-organization-switch.service.ts";
import { SHELL_SESSION } from "./shell-session.ts";
import { translateKey } from "./shell-text.ts";

const ORGANIZATION_TYPES = ["DONOR", "NGO", "DELIVERY_PARTNER"] as const;
const ROLES = [
  "PLATFORM_ADMIN",
  "DONOR_ADMIN",
  "DONOR_STAFF",
  "NGO_ADMIN",
  "NGO_STAFF",
  "DELIVERY_ADMIN",
  "DELIVERY_OPERATOR",
] as const;

/** Characters of the organization id shown to tell two organizations of one type apart. */
const SHORT_ID_LENGTH = 8;

// i18n-used: shell.organizationSwitcherLabel, shell.organizationSwitchFailed
// i18n-used: shell.organizationTypeDONOR, shell.organizationTypeNGO, shell.organizationTypeDELIVERY_PARTNER
// i18n-used: shell.roleLabelPLATFORM_ADMIN, shell.roleLabelDONOR_ADMIN, shell.roleLabelDONOR_STAFF, shell.roleLabelNGO_ADMIN
// i18n-used: shell.roleLabelNGO_STAFF, shell.roleLabelDELIVERY_ADMIN, shell.roleLabelDELIVERY_OPERATOR

interface OrganizationOption {
  readonly organizationId: string;
  readonly label: string;
}

/**
 * Active-organization switcher (Requirement 7.3).
 *
 * Shown only while the session context has more than one membership. It lists exactly the
 * memberships the Gateway returned in `/me`, labelled by organization type, role and a short id
 * (a membership carries no organization name). The choice goes through
 * `ActiveOrganizationSwitchService`. A failed switch shows a polite error and restores the active
 * selection.
 */
@Component({
  selector: "pl-active-organization-switcher",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (options().length > 1) {
      <label class="pl-org-switcher">
        <span class="pl-org-switcher__label">{{ labelText() }}</span>
        <select
          class="pl-org-switcher__select"
          [disabled]="busy()"
          (change)="onChange($event)"
        >
          @for (option of options(); track option.organizationId) {
            <option
              [value]="option.organizationId"
              [selected]="option.organizationId === activeId()"
            >
              {{ option.label }}
            </option>
          }
        </select>
      </label>
    }
    <span class="pl-org-switcher__error" role="status" aria-live="polite">{{
      errorText()
    }}</span>
  `,
  styles: `
    :host {
      display: inline-flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--pl-space-2);
    }
    .pl-org-switcher {
      display: inline-flex;
      align-items: center;
      gap: var(--pl-space-2);
    }
    .pl-org-switcher__select {
      min-block-size: 24px;
      max-inline-size: 100%;
      padding: var(--pl-space-1) var(--pl-space-2);
      color: var(--pl-color-text);
      background: var(--pl-color-surface);
      border: 1px solid var(--pl-color-border);
      border-radius: var(--pl-radius-sm);
      font: inherit;
    }
    .pl-org-switcher__select:focus-visible {
      outline: 2px solid var(--pl-color-focus-ring);
      outline-offset: 2px;
    }
    .pl-org-switcher__error {
      color: var(--pl-color-text);
      font-size: var(--pl-font-size-sm);
    }
    .pl-org-switcher__error:empty {
      display: none;
    }
  `,
})
export class ActiveOrganizationSwitcherComponent {
  private readonly session = inject(SHELL_SESSION);
  private readonly transloco = inject(TranslocoService);
  private readonly switcher = inject(ActiveOrganizationSwitchService);

  private readonly context = toSignal(this.session.context, {
    initialValue: null,
  });
  private readonly labels = toSignal(this.loadLabels(), { initialValue: null });

  protected readonly busy = signal(false);
  protected readonly errorText = signal("");
  protected readonly activeId: Signal<string | undefined> = computed(
    () => this.context()?.activeOrganizationId,
  );
  protected readonly labelText = computed(
    () => this.labels()?.["organizationSwitcherLabel"] ?? "",
  );

  /** One option per Gateway membership. Nothing is added from anywhere else. */
  protected readonly options: Signal<readonly OrganizationOption[]> = computed(
    () => {
      const memberships = this.context()?.memberships ?? [];
      const labels = this.labels();
      if (labels === null) return [];
      return unique(memberships).map((membership) => ({
        organizationId: membership.organizationId,
        label: this.optionLabel(membership, labels),
      }));
    },
  );

  protected async onChange(event: Event): Promise<void> {
    const select = event.target as HTMLSelectElement;
    this.errorText.set("");
    this.busy.set(true);
    try {
      const result = await this.switcher.switchTo(select.value);
      if (result.status === "failed") {
        select.value = this.activeId() ?? "";
        this.errorText.set(
          this.labels()?.["organizationSwitchFailed"] ?? result.messageKey,
        );
      } else if (result.status === "inProgress") {
        select.value = this.activeId() ?? "";
      }
    } finally {
      this.busy.set(false);
    }
  }

  private optionLabel(
    membership: Membership,
    labels: Readonly<Record<string, string>>,
  ): string {
    const type =
      labels[`organizationType${membership.organizationType}`] ??
      membership.organizationType;
    const role = labels[`roleLabel${membership.role}`] ?? membership.role;
    const id = membership.organizationId.slice(0, SHORT_ID_LENGTH);
    return `${type} - ${role} - ${id}`;
  }

  /** Translated texts by key without the `shell.` prefix. Re-emits on language change. */
  private loadLabels(): Observable<Readonly<Record<string, string>> | null> {
    const keys = [
      "organizationSwitcherLabel",
      "organizationSwitchFailed",
      ...ORGANIZATION_TYPES.map((type) => `organizationType${type}`),
      ...ROLES.map((role) => `roleLabel${role}`),
    ];
    return combineLatest(
      keys.map((key) =>
        translateKey(this.transloco, `shell.${key}`).pipe(
          map((text): readonly [string, string] => [key, text ?? key]),
        ),
      ),
    ).pipe(map((entries) => Object.fromEntries(entries)));
  }
}

/** Drops repeated organization ids, keeping the first membership. */
function unique(memberships: readonly Membership[]): readonly Membership[] {
  const seen = new Set<string>();
  return memberships.filter((membership) => {
    if (seen.has(membership.organizationId)) return false;
    seen.add(membership.organizationId);
    return true;
  });
}
