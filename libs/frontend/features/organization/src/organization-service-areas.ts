import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  effect,
  inject,
  signal,
} from "@angular/core";
import { ReactiveFormsModule, type FormControl } from "@angular/forms";
import { TranslocoPipe } from "@jsverse/transloco";
import {
  API_CLIENT,
  createSubmission,
  normalizeNonEnvelopeFailure,
  type ApiResponse,
} from "@pantryloop/frontend/core/api";
import { registerSessionScoped } from "@pantryloop/frontend/core/auth";
import {
  SubmitGuard,
  zodObjectToForm,
} from "@pantryloop/frontend/shared/forms";
import { isApiError, type ApiError } from "@pantryloop/frontend/shared/models";
import { ButtonComponent } from "@pantryloop/frontend/shared/ui";
import { z } from "zod";
import { OrganizationStore } from "./organization-store.ts";

const point = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
});
const geometry = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("RADIUS"),
    center: point,
    radiusMeters: z.number().positive(),
  }),
  z.object({
    kind: z.literal("POLYGON"),
    vertices: z.array(point).min(3).max(10_000),
  }),
]);
const area = z.intersection(
  geometry,
  z.object({ id: z.uuid(), createdAt: z.string() }),
);
type Area = z.infer<typeof area>;
const input = z.string({ error: "organization.invalidArea" });
const areaInputs = z.object({
  kind: z.enum(["RADIUS", "POLYGON"], { error: "organization.invalidArea" }),
  latitude: input,
  longitude: input,
  radius: input,
  vertices: input,
});
const defaults = {
  kind: "RADIUS",
  latitude: "",
  longitude: "",
  radius: "",
  vertices: "",
};
export function parseArea(
  kind: string,
  latitude: string,
  longitude: string,
  radius: string,
  vertices: string,
) {
  const numbers = (value: string) =>
    value.trim() === "" ? NaN : Number(value);
  return geometry.safeParse(
    kind === "RADIUS"
      ? {
          kind,
          center: { lat: numbers(latitude), lng: numbers(longitude) },
          radiusMeters: numbers(radius),
        }
      : {
          kind,
          vertices: vertices
            .trim()
            .split(/\r?\n/)
            .map((line) => {
              const [lat, lng, extra] = line.split(",");
              return {
                lat: extra === undefined ? numbers(lat ?? "") : NaN,
                lng: numbers(lng ?? ""),
              };
            }),
        },
  );
}
function decode<T>(response: ApiResponse, schema: z.ZodType<T>): T {
  const parsed = schema.safeParse(response.body);
  if (!parsed.success)
    throw normalizeNonEnvelopeFailure({
      kind: "contract",
      status: response.status,
      correlationIdHeader: response.correlationId ?? null,
    });
  return parsed.data;
}

// @holds-session-data: component-scoped form/list cleared and requests aborted on tenant/session changes and destruction
@Component({
  standalone: true,
  imports: [ReactiveFormsModule, TranslocoPipe, ButtonComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2>{{ "organization.serviceAreas" | transloco }}</h2>
    @if (available()) {
      @if (loading()) {
        <p role="status">{{ "ui.state.loading.label" | transloco }}</p>
      }
      @if (error(); as failure) {
        <div role="alert">
          <p>
            {{ failure.i18nKey | transloco }} <code>{{ failure.code }}</code>
          </p>
          @if (failure.correlationId) {
            <p>
              {{ "ui.state.error.supportReference" | transloco }}:
              {{ failure.correlationId }}
            </p>
          }
          <pl-button
            variant="secondary"
            [disabled]="loading() || guard.pending()"
            (click)="load()"
            >{{ "ui.state.retry" | transloco }}</pl-button
          >
        </div>
      }
      @if (saved()) {
        <p role="status">{{ "organization.saved" | transloco }}</p>
      }
      @if (loaded() && areas().length === 0) {
        <p>{{ "organization.noAreas" | transloco }}</p>
      }
      <ul>
        @for (area of areas(); track area.id) {
          <li>
            <p>
              {{
                (area.kind === "RADIUS"
                  ? "organization.radiusArea"
                  : "organization.polygonArea"
                ) | transloco
              }}
            </p>
            @if (area.kind === "RADIUS") {
              <p>
                {{ area.center.lat }}, {{ area.center.lng }} -
                {{ area.radiusMeters }} {{ "organization.meters" | transloco }}
              </p>
            } @else {
              <ol>
                @for (point of area.vertices; track $index) {
                  <li>{{ point.lat }}, {{ point.lng }}</li>
                }
              </ol>
            }
            @if (workspace.canEdit()) {
              <pl-button
                variant="secondary"
                [disabled]="guard.pending()"
                (click)="edit(area)"
                >{{ "organization.editArea" | transloco }}</pl-button
              >
              @if (confirming === area.id) {
                <p>{{ "organization.confirmRemoveArea" | transloco }}</p>
                <pl-button
                  [disabled]="guard.pending()"
                  (click)="remove(area.id)"
                  >{{ "organization.confirm" | transloco }}</pl-button
                >
                <pl-button
                  variant="text"
                  [disabled]="guard.pending()"
                  (click)="confirming = null"
                  >{{ "organization.cancel" | transloco }}</pl-button
                >
              } @else {
                <pl-button
                  variant="text"
                  [disabled]="guard.pending()"
                  (click)="confirming = area.id"
                  >{{ "organization.removeArea" | transloco }}</pl-button
                >
              }
            }
          </li>
        }
      </ul>
      @if (workspace.canEdit()) {
        @if (invalid()) {
          <p role="alert">{{ "organization.invalidArea" | transloco }}</p>
        }
        <form [formGroup]="form" (ngSubmit)="save()" novalidate>
          <fieldset [disabled]="guard.pending()">
            <label for="area-kind">{{
              "organization.areaKind" | transloco
            }}</label>
            <select id="area-kind" [formControl]="control('kind')">
              <option value="RADIUS">
                {{ "organization.radiusArea" | transloco }}
              </option>
              <option value="POLYGON">
                {{ "organization.polygonArea" | transloco }}
              </option>
            </select>
            @if (kind === "RADIUS") {
              <label for="area-latitude">{{
                "organization.latitude" | transloco
              }}</label><input
                id="area-latitude"
                [formControl]="control('latitude')"
                inputmode="decimal"
              />
              <label for="area-longitude">{{
                "organization.longitude" | transloco
              }}</label><input
                id="area-longitude"
                [formControl]="control('longitude')"
                inputmode="decimal"
              />
              <label for="area-radius">{{
                "organization.radiusMeters" | transloco
              }}</label><input
                id="area-radius"
                [formControl]="control('radius')"
                inputmode="decimal"
              />
            } @else {
              <label for="area-vertices">{{
                "organization.vertices" | transloco
              }}</label><textarea
                id="area-vertices"
                [formControl]="control('vertices')"
                maxlength="400000"
              ></textarea>
            }
            <pl-button type="submit" [disabled]="guard.pending()">{{
              "organization.saveArea" | transloco
            }}</pl-button>
            <pl-button
              variant="text"
              [disabled]="guard.pending()"
              (click)="resetForm()"
              >{{ "organization.newArea" | transloco }}</pl-button
            >
          </fieldset>
        </form>
      }
    } @else {
      <p>{{ "organization.areasUnavailable" | transloco }}</p>
    }
  `,
  styles: `
    :host {
      display: block;
      overflow-wrap: anywhere;
    }
    fieldset {
      display: grid;
      gap: var(--pl-space-2);
      border: 0;
      padding: 0;
      min-inline-size: 0;
      max-inline-size: 40rem;
    }
    input,
    select,
    textarea {
      box-sizing: border-box;
      inline-size: 100%;
      min-block-size: 2.75rem;
      font: inherit;
    }
    li {
      margin-block-end: var(--pl-space-4);
    }
  `,
})
export class OrganizationServiceAreasComponent {
  protected readonly workspace = inject(OrganizationStore);
  private readonly client = inject(API_CLIENT);
  protected readonly guard = new SubmitGuard();
  protected readonly areas = signal<readonly Area[]>([]);
  protected readonly loading = signal(false);
  protected readonly loaded = signal(false);
  protected readonly error = signal<ApiError | null>(null);
  protected readonly saved = signal(false);
  protected readonly invalid = signal(false);
  protected readonly form = zodObjectToForm(areaInputs, defaults).form;
  protected get kind(): unknown {
    return this.control("kind").value;
  }
  protected confirming: string | null = null;
  private editing: string | null = null;
  private controller = new AbortController();
  private epoch = 0;
  private sequence = 0;
  protected available(): boolean {
    const p = this.workspace.profile();
    return p !== null && p.organizationType !== "DONOR";
  }
  constructor() {
    const clear = () => {
      this.epoch++;
      this.sequence++;
      this.controller.abort();
      this.controller = new AbortController();
      this.areas.set([]);
      this.loading.set(false);
      this.loaded.set(false);
      this.error.set(null);
      this.saved.set(false);
      this.confirming = null;
      this.resetForm();
    };
    registerSessionScoped("organization.service-areas", clear);
    inject(DestroyRef).onDestroy(clear);
    effect(() => {
      if (this.available()) void this.load();
    });
  }
  protected control(name: keyof typeof defaults): FormControl<unknown> {
    const control = this.form.controls[name];
    if (control === undefined) throw new Error("Missing service-area control");
    return control;
  }
  protected resetForm(): void {
    this.editing = null;
    this.form.reset(defaults);
    this.invalid.set(false);
  }
  protected edit(value: Area): void {
    this.resetForm();
    this.editing = value.id;
    this.form.reset(
      value.kind === "RADIUS"
        ? {
            ...defaults,
            kind: value.kind,
            latitude: String(value.center.lat),
            longitude: String(value.center.lng),
            radius: String(value.radiusMeters),
          }
        : {
            ...defaults,
            kind: value.kind,
            vertices: value.vertices.map((p) => `${p.lat},${p.lng}`).join("\n"),
          },
    );
  }
  protected async load(): Promise<void> {
    const id = this.workspace.profile()?.id;
    if (id === undefined || !this.available()) return;
    const epoch = this.epoch,
      sequence = ++this.sequence;
    this.loading.set(true);
    this.loaded.set(false);
    this.error.set(null);
    try {
      const result = decode(
        await this.client.get(`/organizations/${id}/service-areas`, {
          signal: this.controller.signal,
        }),
        z.object({ items: z.array(area) }),
      );
      if (epoch === this.epoch && sequence === this.sequence) {
        this.areas.set(result.items);
        this.loaded.set(true);
      }
    } catch (error) {
      if (epoch === this.epoch && sequence === this.sequence)
        this.error.set(
          isApiError(error)
            ? error
            : normalizeNonEnvelopeFailure({ kind: "contract" }),
        );
    } finally {
      if (epoch === this.epoch && sequence === this.sequence)
        this.loading.set(false);
    }
  }
  protected async save(): Promise<void> {
    const values = areaInputs.safeParse(this.form.getRawValue());
    if (!values.success) {
      this.invalid.set(true);
      return;
    }
    const v = values.data;
    const parsed = parseArea(
      v.kind,
      v.latitude,
      v.longitude,
      v.radius,
      v.vertices,
    );
    if (!parsed.success) {
      this.invalid.set(true);
      return;
    }
    await this.change(this.editing, parsed.data);
  }
  protected async remove(id: string): Promise<void> {
    await this.change(id, null);
  }
  private async change(
    id: string | null,
    body: z.infer<typeof geometry> | null,
  ): Promise<void> {
    if (!this.workspace.canEdit()) {
      this.error.set({
        kind: "forbidden",
        code: "FORBIDDEN",
        retryable: false,
        i18nKey: "ui.errors.forbidden",
      });
      return;
    }
    const organization = this.workspace.profile();
    if (organization === null) return;
    await this.guard.run(async () => {
      const epoch = this.epoch,
        submission = createSubmission(),
        options = { signal: this.controller.signal };
      const path = `/organizations/${organization.id}/service-areas${id === null ? "" : "/" + id}`;
      this.error.set(null);
      this.saved.set(false);
      try {
        const response =
          body === null
            ? await this.client.delete(path, submission, options)
            : id === null
              ? await this.client.post(path, body, submission, options)
              : await this.client.put(path, body, submission, options);
        decode(
          response,
          z.object({
            aggregateVersion: z.number().int().positive(),
            activeServiceAreaIds: z.array(z.uuid()),
          }),
        );
        if (epoch !== this.epoch) return;
        this.confirming = null;
        this.resetForm();
        this.saved.set(true);
        await this.workspace.load();
        if (epoch === this.epoch) await this.load();
      } catch (error) {
        if (epoch === this.epoch)
          this.error.set(
            isApiError(error)
              ? error
              : normalizeNonEnvelopeFailure({ kind: "contract" }),
          );
      }
    });
  }
}
