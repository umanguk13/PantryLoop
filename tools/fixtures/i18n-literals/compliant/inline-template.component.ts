import { Component } from "@angular/core";

@Component({
  selector: "pl-compliant-inline",
  template: `
    <h1>{{ "donor.welcome" | transloco }}</h1>
    <button [title]="'donor.save' | transloco" [class]="active ? 'on' : 'off'">
      {{ t("donor.save") }}
    </button>
    <span>&nbsp;</span>
    <a [routerLink]="['/donations']">{{ count }}</a>
  `,
})
export class CompliantInlineComponent {
  readonly active = true;
  readonly count = 3;
  readonly t = (key: string): string => key;
}
