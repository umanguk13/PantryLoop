import { Component } from "@angular/core";

@Component({ selector: "pl-violation-code", template: "" })
export class ViolationCodeComponent {
  readonly title = "Nearby donations";
  readonly actions = [{ label: "Reserve" }];
  confirmCancel(): boolean {
    return confirm("Cancel this reservation?");
  }
}
