import {
  DestroyRef,
  Directive,
  ElementRef,
  Renderer2,
  effect,
  inject,
} from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import { TranslocoService } from "@jsverse/transloco";
import { catchError, of } from "rxjs";
import { ConnectivityService } from "./connectivity.service.ts";

/** i18n key (scope `shell`) of the explanation shown next to a disabled action. */
export const OFFLINE_ACTION_DISABLED_KEY = "shell.offlineActionDisabled";

let nextNoteId = 0;

/**
 * Disables an action that mutates server state while the device is offline and says why
 * (Requirement 23.6). Put it on a native `button` or on a `pl-button`. While offline the control
 * (or the buttons inside a `pl-button`) gets `disabled`, and a visible note linked through
 * `aria-describedby` explains it. Clicks are also stopped in the capture phase, so a handler bound
 * on a wrapper never runs. Nothing is queued: after reconnect the user acts again.
 *
 * i18n-used: shell.offlineActionDisabled
 */
@Directive({
  selector: "[plDisableWhenOffline]",
  standalone: true,
})
export class DisableWhenOfflineDirective {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly renderer = inject(Renderer2);
  private readonly connectivity = inject(ConnectivityService);
  private readonly transloco = inject(TranslocoService);
  private readonly noteId = `pl-offline-note-${(nextNoteId += 1).toString()}`;
  private note: HTMLElement | null = null;

  private readonly text = toSignal(
    this.transloco
      .selectTranslate("offlineActionDisabled", {}, { scope: "shell" })
      .pipe(catchError(() => of(OFFLINE_ACTION_DISABLED_KEY))),
    { initialValue: "" },
  );

  constructor() {
    const element = this.host.nativeElement;
    const block = (event: Event): void => {
      if (!this.connectivity.online()) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    };
    element.addEventListener("click", block, true);
    inject(DestroyRef).onDestroy(() => {
      element.removeEventListener("click", block, true);
      this.removeNote();
    });

    effect(() => {
      const offline = !this.connectivity.online();
      const text = this.text();
      this.applyDisabled(offline);
      if (offline && text !== "") this.showNote(text);
      else this.removeNote();
    });
  }

  private controls(): HTMLElement[] {
    const element = this.host.nativeElement;
    return element instanceof HTMLButtonElement
      ? [element]
      : Array.from(element.querySelectorAll<HTMLElement>("button"));
  }

  private applyDisabled(offline: boolean): void {
    const element = this.host.nativeElement;
    for (const control of this.controls()) {
      if (offline) {
        this.renderer.setAttribute(control, "disabled", "");
        this.renderer.setAttribute(control, "aria-describedby", this.noteId);
      } else {
        this.renderer.removeAttribute(control, "disabled");
        this.renderer.removeAttribute(control, "aria-describedby");
      }
    }
    if (offline) this.renderer.setAttribute(element, "aria-disabled", "true");
    else this.renderer.removeAttribute(element, "aria-disabled");
  }

  private showNote(text: string): void {
    if (this.note === null) {
      const element = this.host.nativeElement;
      const note = this.renderer.createElement("span") as HTMLElement;
      this.renderer.setAttribute(note, "id", this.noteId);
      this.renderer.setAttribute(note, "class", "pl-offline-action-note");
      this.renderer.setStyle(note, "font-size", "var(--pl-font-size-sm)");
      this.renderer.setStyle(note, "margin-inline-start", "var(--pl-space-2)");
      const parent = this.renderer.parentNode(element) as Node | null;
      if (parent === null) return;
      this.renderer.insertBefore(
        parent,
        note,
        this.renderer.nextSibling(element),
      );
      this.note = note;
    }
    this.note.textContent = text;
  }

  private removeNote(): void {
    if (this.note === null) return;
    this.note.remove();
    this.note = null;
  }
}
