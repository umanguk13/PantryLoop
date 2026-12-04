import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  DestroyRef,
  ElementRef,
  effect,
  inject,
  signal,
} from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import { ReactiveFormsModule, type FormControl } from "@angular/forms";
import { RouterLink } from "@angular/router";
import { TranslocoPipe, TranslocoService } from "@jsverse/transloco";
import { registerSessionScoped } from "@pantryloop/frontend/core/auth";
import { provideI18nScope } from "@pantryloop/frontend/core/i18n";
import {
  FieldControlDirective,
  FormFieldComponent,
  focusFirstInvalid,
  zodObjectToForm,
} from "@pantryloop/frontend/shared/forms";
import { ButtonComponent } from "@pantryloop/frontend/shared/ui";
import { combineLatest } from "rxjs";
import {
  donationFormSchema,
  emptyDonationForm,
  listingStatus,
  pickupSchema,
  emptyPickupForm,
  unsupportedClears,
  type DonationForm,
  type DonationReferences,
} from "./donation-api.ts";
import { DonationStore } from "./donation-store.ts";

@Component({
  standalone: true,
  imports: [
    ReactiveFormsModule,
    RouterLink,
    TranslocoPipe,
    FormFieldComponent,
    FieldControlDirective,
    ButtonComponent,
  ],
  providers: [...provideI18nScope("donation", "ui")],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (ready()) {
      <h2>{{ "donation.dashboard" | transloco }}</h2>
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
      @if (store.loading() || store.opening()) {
        <p role="status">{{ "ui.state.loading.label" | transloco }}</p>
      }
      @if (store.saved()) {
        <p role="status">{{ "donation.saved" | transloco }}</p>
      }
      <label for="donation-filter">{{
        "donation.statusFilter" | transloco
      }}</label>
      <select
        #filter
        id="donation-filter"
        [value]="store.filter()"
        [disabled]="store.guard.pending()"
        (change)="store.filter.set(filter.value); store.load()"
      >
        <option value="">{{ "donation.all" | transloco }}</option>
        @for (status of statuses; track status) {
          <option [value]="status">
            {{ "donation.status" + status | transloco }}
          </option>
        }
      </select>
      @if (store.loaded() && store.items().length === 0) {
        <p>{{ "donation.empty" | transloco }}</p>
      }
      <ul>
        @for (item of store.items(); track item.id) {
          <li>
            <pl-button
              variant="text"
              [disabled]="store.guard.pending()"
              (click)="store.open(item.id)"
              >{{ item.foodName }}</pl-button
            >
            <span
              >{{ "donation.status" + item.listingStatus | transloco }} -
              {{
                "donation.availability" + item.availabilityStatus | transloco
              }}</span
            >
          </li>
        }
      </ul>
      @if (store.nextCursor(); as cursor) {
        <pl-button
          variant="secondary"
          [disabled]="store.loading() || store.guard.pending()"
          (click)="store.load(cursor)"
          >{{ "donation.next" | transloco }}</pl-button
        >
      }
      <pl-button
        variant="secondary"
        [disabled]="store.guard.pending()"
        (click)="store.newDraft(); form.reset(defaults)"
        >{{ "donation.new" | transloco }}</pl-button
      >
      <h3>
        {{
          (store.selected() ? "donation.edit" : "donation.create") | transloco
        }}
      </h3>
      <p>{{ "donation.catalogHelp" | transloco }}</p>
      <a routerLink="/ai-assistance">{{ "donation.aiAssistance" | transloco }}</a>
      @if (localError()) {
        <p role="alert">{{ localError() | transloco }}</p>
      }
      <form [formGroup]="form" (ngSubmit)="save()" novalidate>
        <fieldset
          [disabled]="store.guard.pending() || store.opening() || terminal()"
        >
          @for (field of fields; track field.name) {
            <pl-form-field
              [controlId]="'donation-' + field.name"
              [labelKey]="'donation.' + field.name"
              [control]="control(field.name)"
              [required]="field.name === 'foodName'"
            >
              @if (field.name === "description") {
                <textarea
                  plFieldControl
                  [formControl]="control(field.name)"
                  maxlength="2000"
                ></textarea>
              } @else if (field.name === "allergenMode") {
                <select plFieldControl [formControl]="control(field.name)">
                  <option value="">
                    {{ "donation.notSpecified" | transloco }}
                  </option>
                  @for (mode of allergenModes; track mode) {
                    <option [value]="mode">
                      {{ "donation.allergen" + mode | transloco }}
                    </option>
                  }
                </select>
              } @else {
                <input
                  plFieldControl
                  [type]="field.type"
                  [formControl]="control(field.name)"
                  [attr.list]="
                    field.catalog ? 'donation-values-' + field.name : null
                  "
                  [attr.maxlength]="field.name === 'foodName' ? 200 : 4096"
                />
                @if (field.catalog; as catalog) {
                  <datalist [id]="'donation-values-' + field.name">
                    @for (option of values(catalog); track option) {
                      <option [value]="option"></option>
                    }
                  </datalist>
                }
              }
            </pl-form-field>
          }
          @if (store.selected()?.listingStatus === "PUBLISHED") {
            <label for="donation-edit-policy">{{
              "donation.policyVersion" | transloco
            }}</label>
            <input
              #editPolicy
              id="donation-edit-policy"
              maxlength="64"
              [value]="editPolicyVersion()"
              (input)="editPolicyVersion.set(editPolicy.value)"
            />
            <label
              ><input
                #editConfirmation
                id="donation-edit-confirmation"
                type="checkbox"
                [checked]="editConfirmed()"
                (change)="editConfirmed.set(editConfirmation.checked)"
              />{{ "donation.confirmPublishedEdit" | transloco }}</label
            >
          }
          <pl-button
            type="submit"
            [disabled]="store.guard.pending() || store.opening() || terminal()"
            >{{ "donation.saveDraft" | transloco }}</pl-button
          >
        </fieldset>
      </form>
      @if (store.selected(); as selected) {
        <h3>{{ "donation.pickup" | transloco }}</h3>
        <p>{{ "donation.pickupPrivacy" | transloco }}</p>
        <form [formGroup]="pickupForm" (ngSubmit)="savePickup()" novalidate>
          <fieldset [disabled]="store.guard.pending() || terminal()">
            @for (name of pickupFields; track name) {
              <pl-form-field
                [controlId]="'donation-pickup-' + name"
                [labelKey]="'donation.' + name"
                [control]="pickupControl(name)"
                [required]="
                  name === 'exactAddress' ||
                  name === 'exactLat' ||
                  name === 'exactLng'
                "
              >
                <input
                  plFieldControl
                  type="text"
                  [formControl]="pickupControl(name)"
                  [attr.maxlength]="name === 'pickupInstructions' ? 1000 : 500"
                  autocomplete="off"
                />
              </pl-form-field>
            }
            <pl-button
              type="submit"
              [disabled]="store.guard.pending() || terminal()"
              >{{ "donation.savePickup" | transloco }}</pl-button
            >
          </fieldset>
        </form>
        <h3>{{ "donation.images" | transloco }}</h3>
        <p>{{ "donation.imagesHelp" | transloco }}</p>
        <label for="donation-image">{{
          "donation.selectImage" | transloco
        }}</label>
        <input
          #file
          id="donation-image"
          type="file"
          accept="image/*"
          [disabled]="store.guard.pending() || terminal()"
          (change)="chooseFile(file)"
        />
        @if (preview(); as url) {
          <img [src]="url" [alt]="'donation.preview' | transloco" />
        }
        <pl-button
          variant="secondary"
          [disabled]="!selectedFile || store.guard.pending() || terminal()"
          (click)="upload()"
          >{{ "donation.upload" | transloco }}</pl-button
        >
        <ul>
          @for (image of store.images(); track image.id) {
            <li>
              {{ image.contentType }} - {{ image.sizeBytes }}
              {{ "donation.bytes" | transloco }}
            </li>
          }
        </ul>
        @if (
          selected.listingStatus === "DRAFT" ||
          selected.listingStatus === "PAUSED"
        ) {
          <label for="donation-policy">{{
            "donation.policyVersion" | transloco
          }}</label>
          <input
            #policy
            id="donation-policy"
            maxlength="64"
            [disabled]="store.guard.pending()"
          />
          <label
            ><input
              #confirmation
              type="checkbox"
              [checked]="confirmed()"
              (change)="confirmed.set(confirmation.checked)"
              [disabled]="store.guard.pending()"
            />{{ "donation.confirmPublication" | transloco }}</label
          >
          <pl-button
            [disabled]="store.guard.pending() || !confirmed() || form.dirty"
            (click)="
              store.action(
                selected.listingStatus === 'DRAFT' ? 'publish' : 'resume',
                selected.listingStatus === 'DRAFT' && policy.value.trim()
                  ? { declarationPolicyVersion: policy.value.trim() }
                  : {}
              )
            "
            >{{
              (selected.listingStatus === "DRAFT"
                ? "donation.publish"
                : "donation.resume"
              ) | transloco
            }}</pl-button
          >
          <p>{{ "donation.saveBeforePublish" | transloco }}</p>
        }
        @if (selected.listingStatus === "PUBLISHED") {
          <pl-button
            variant="secondary"
            [disabled]="store.guard.pending() || form.dirty"
            (click)="store.action('pause', {})"
            >{{ "donation.pause" | transloco }}</pl-button
          >
        }
        @if (!terminal()) {
          <label for="donation-cancel-reason">{{
            "donation.reasonCode" | transloco
          }}</label>
          <input
            #reason
            id="donation-cancel-reason"
            maxlength="64"
            [disabled]="store.guard.pending()"
          />
          <label
            ><input
              #cancelConfirmation
              type="checkbox"
              [checked]="cancelConfirmed()"
              (change)="cancelConfirmed.set(cancelConfirmation.checked)"
              [disabled]="store.guard.pending()"
            />{{ "donation.confirmCancel" | transloco }}</label
          >
          <pl-button
            variant="secondary"
            [disabled]="store.guard.pending() || !cancelConfirmed()"
            (click)="cancel(reason.value)"
            >{{ "donation.cancel" | transloco }}</pl-button
          >
        }
        <h3>{{ "donation.history" | transloco }}</h3>
        <ol>
          @for (entry of store.history(); track entry.id) {
            <li>
              {{ entry.occurredAt }} -
              {{ "donation.history" + entry.kind | transloco }}
              {{ entry.toListingStatus }} {{ entry.toAvailabilityStatus }}
              {{ entry.reasonCode }} {{ entry.changeKind }}
              {{ entry.newQuantity }} {{ entry.newUnitCode }}
              {{ entry.changedFieldCodes?.join(", ") }}
            </li>
          }
        </ol>
        @if (store.historyCursor(); as cursor) {
          <pl-button variant="secondary" (click)="store.loadHistory(cursor)">{{
            "donation.nextHistory" | transloco
          }}</pl-button>
        }
      }
    }
  `,
  styles: `
    :host {
      display: block;
      max-inline-size: 64rem;
      overflow-wrap: anywhere;
    }
    fieldset {
      display: grid;
      gap: var(--pl-space-4);
      border: 0;
      padding: 0;
      min-inline-size: 0;
    }
    input,
    select,
    textarea {
      box-sizing: border-box;
      max-inline-size: 100%;
      min-block-size: 2.75rem;
      font: inherit;
    }
    input:not([type="checkbox"]),
    textarea {
      inline-size: 100%;
    }
    form {
      max-inline-size: 42rem;
      margin-block: var(--pl-space-4);
    }
    li,
    label {
      margin-block: var(--pl-space-2);
    }
    label {
      display: block;
    }
    img {
      display: block;
      max-inline-size: 100%;
      max-block-size: 20rem;
    }
  `,
})
export class DonationPage {
  protected readonly store = inject(DonationStore);
  protected readonly defaults = emptyDonationForm;
  protected readonly form = zodObjectToForm(
    donationFormSchema,
    emptyDonationForm,
  ).form;
  protected readonly pickupForm = zodObjectToForm(pickupSchema, emptyPickupForm)
    .form;
  protected readonly pickupFields = [
    "exactAddress",
    "exactLat",
    "exactLng",
    "pickupInstructions",
    "publicLabel",
    "localityLabel",
  ] as const;
  protected readonly confirmed = signal(false);
  protected readonly editConfirmed = signal(false);
  protected readonly editPolicyVersion = signal("");
  protected readonly cancelConfirmed = signal(false);
  protected readonly statuses = listingStatus.options;
  protected readonly allergenModes = [
    "LISTED",
    "NONE_DECLARED",
    "UNKNOWN",
  ] as const;
  protected readonly preview = signal<string | null>(null);
  protected selectedFile: File | null = null;
  protected readonly localError = signal<string | null>(null);
  private readonly i18n = inject(TranslocoService);
  private readonly translations = toSignal(
    combineLatest([
      this.i18n.selectTranslate("dashboard", {}, { scope: "donation" }),
      this.i18n.selectTranslate("state.error.title", {}, { scope: "ui" }),
    ]),
  );
  protected readonly ready = () => this.translations() !== undefined;
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly cdr = inject(ChangeDetectorRef);
  protected readonly fields: readonly {
    name: keyof DonationForm;
    type: string;
    catalog?: keyof DonationReferences;
  }[] = [
    { name: "foodName", type: "text" },
    { name: "description", type: "text" },
    { name: "categoryCode", type: "text", catalog: "categories" },
    { name: "foodConditionCode", type: "text", catalog: "foodConditions" },
    { name: "quantity", type: "text" },
    { name: "unitCode", type: "text", catalog: "units" },
    { name: "allergenMode", type: "text" },
    { name: "allergenCodes", type: "text", catalog: "allergens" },
    { name: "storageCodes", type: "text", catalog: "storageCodes" },
    { name: "handlingCodes", type: "text", catalog: "handlingCodes" },
    { name: "preparedAt", type: "datetime-local" },
    { name: "useByAt", type: "datetime-local" },
    { name: "collectionWindowStartAt", type: "datetime-local" },
    { name: "collectionDeadlineAt", type: "datetime-local" },
  ];
  constructor() {
    const clear = () => {
      this.form.reset(emptyDonationForm);
      this.pickupForm.reset(emptyPickupForm);
      this.confirmed.set(false);
      this.editConfirmed.set(false);
      this.editPolicyVersion.set("");
      this.cancelConfirmed.set(false);
      this.clearFile();
      this.localError.set(null);
    };
    registerSessionScoped("donation.form", clear);
    inject(DestroyRef).onDestroy(clear);
    effect(() => {
      const current = this.store.selected();
      this.pickupForm.reset(emptyPickupForm);
      this.confirmed.set(false);
      this.editConfirmed.set(false);
      this.editPolicyVersion.set("");
      this.cancelConfirmed.set(false);
      this.clearFile();
      this.localError.set(null);
      if (current === null) {
        this.form.reset(emptyDonationForm);
        return;
      }
      this.form.reset({
        ...current,
        quantity: current.quantity?.toString() ?? "",
        unitCode: current.unitCode ?? "",
        description: current.description ?? "",
        categoryCode: current.categoryCode ?? "",
        foodConditionCode: current.foodConditionCode ?? "",
        allergenMode: current.allergenMode ?? "",
        ...Object.fromEntries(
          (["allergenCodes", "storageCodes", "handlingCodes"] as const).map(
            (key) => [key, current[key].join(", ")],
          ),
        ),
        ...Object.fromEntries(
          (
            [
              "preparedAt",
              "useByAt",
              "collectionWindowStartAt",
              "collectionDeadlineAt",
            ] as const
          ).map((key) => {
            const value = current[key];
            return [
              key,
              value === null
                ? ""
                : new Date(
                    Date.parse(value) -
                      new Date(value).getTimezoneOffset() * 60_000,
                  )
                    .toISOString()
                    .slice(0, 16),
            ];
          }),
        ),
      });
    });
  }
  protected terminal(): boolean {
    const value = this.store.selected();
    return (
      value !== null &&
      (value.listingStatus === "CANCELLED" ||
        value.listingStatus === "EXPIRED" ||
        value.availabilityStatus === "COMPLETED")
    );
  }
  protected control(key: keyof DonationForm): FormControl<unknown> {
    const control = this.form.controls[key];
    if (control === undefined) throw new Error("Missing donation form control");
    return control;
  }
  protected values(key: keyof DonationReferences): readonly string[] {
    return this.store.references()?.[key].values ?? [];
  }
  protected async save(): Promise<void> {
    if (this.store.guard.pending() || this.terminal()) return;
    this.localError.set(null);
    const parsed = donationFormSchema.safeParse(this.form.getRawValue());
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        const key = issue.path[0];
        if (typeof key === "string")
          this.form.controls[key]?.setErrors({ zod: issue.message });
      }
      this.form.markAllAsTouched();
      this.cdr.detectChanges();
      focusFirstInvalid(this.host.nativeElement);
      return;
    }
    const current = this.store.selected();
    const cleared = current === null ? [] : unsupportedClears(parsed.data, current);
    if (cleared.length > 0) {
      for (const key of cleared)
        this.form.controls[key]?.setErrors({ zod: "donation.cannotClear" });
      this.form.markAllAsTouched();
      this.cdr.detectChanges();
      focusFirstInvalid(this.host.nativeElement);
      return;
    }
    const published = current?.listingStatus === "PUBLISHED";
    const policy = this.editPolicyVersion().trim();
    if (published && (!policy || !this.editConfirmed())) {
      this.localError.set("donation.editConfirmationRequired");
      return;
    }
    await this.store.save(parsed.data, published ? policy : undefined);
  }
  private clearFile(): void {
    const old = this.preview();
    if (old !== null) URL.revokeObjectURL(old);
    this.preview.set(null);
    this.selectedFile = null;
    const input =
      this.host.nativeElement.querySelector<HTMLInputElement>(
        "#donation-image",
      );
    if (input !== null) input.value = "";
  }
  protected chooseFile(input: HTMLInputElement): void {
    const file = input.files?.[0];
    this.clearFile();
    if (file !== undefined) {
      this.selectedFile = file;
      this.preview.set(URL.createObjectURL(file));
    }
  }
  protected async upload(): Promise<void> {
    const file = this.selectedFile;
    if (file !== null) await this.store.upload(file);
  }
  protected async cancel(value: string): Promise<void> {
    const reasonCode = value.trim();
    if (!/^[A-Z][A-Z0-9_]{0,63}$/.test(reasonCode)) {
      this.localError.set("donation.invalidReason");
      return;
    }
    this.localError.set(null);
    await this.store.action("cancel", { reasonCode });
  }
  protected pickupControl(
    name: keyof typeof emptyPickupForm,
  ): FormControl<unknown> {
    const control = this.pickupForm.controls[name];
    if (control === undefined) throw new Error("Missing pickup form control");
    return control;
  }
  protected async savePickup(): Promise<void> {
    if (this.store.guard.pending() || this.terminal()) return;
    const parsed = pickupSchema.safeParse(this.pickupForm.getRawValue());
    if (!parsed.success) {
      this.pickupForm.markAllAsTouched();
      this.cdr.detectChanges();
      focusFirstInvalid(this.host.nativeElement);
      return;
    }
    await this.store.pickup(parsed.data);
  }
}
// i18n-used: donation.foodName, donation.description, donation.categoryCode, donation.foodConditionCode, donation.quantity, donation.unitCode
// i18n-used: donation.allergenMode, donation.allergenCodes, donation.storageCodes, donation.handlingCodes, donation.preparedAt, donation.useByAt, donation.collectionWindowStartAt, donation.collectionDeadlineAt
// i18n-used: donation.statusDRAFT, donation.statusPUBLISHED, donation.statusPAUSED, donation.statusCANCELLED, donation.statusEXPIRED
// i18n-used: donation.availabilityAVAILABLE, donation.availabilityRESERVED, donation.availabilityCOMPLETED
// i18n-used: donation.allergenLISTED, donation.allergenNONE_DECLARED, donation.allergenUNKNOWN
// i18n-used: donation.historySTATUS, donation.historyQUANTITY, donation.historyREVISION, donation.invalidReason, donation.editConfirmationRequired, donation.cannotClear
// i18n-used: donation.exactAddress, donation.exactLat, donation.exactLng, donation.pickupInstructions, donation.publicLabel, donation.localityLabel
// i18n-used: donation.create, donation.edit, donation.publish, donation.resume
