import { Component } from "@angular/core";

@Component({ selector: "pl-compliant-code", template: "" })
export class CompliantCodeComponent {
  readonly titleKey = "donor.nearby";
  readonly actions = [{ labelKey: "donor.reserve", id: "reserve" }];
  readonly cssClass = "primary";
}

// Not a component: literals outside @Component classes are out of scope.
export const plainConfig = { title: "Not a component" };
