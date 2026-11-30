import "./test-setup.ts";
import { Component } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { beforeAll, describe, expect, it } from "vitest";
import { initAngularTestEnvironment } from "./test-setup.ts";
import { ButtonComponent, CardComponent } from "./index.ts";

@Component({
  standalone: true,
  imports: [ButtonComponent, CardComponent],
  template: `
    <pl-card [elevated]="true"><p class="body">Body</p></pl-card>
    <pl-button variant="secondary" type="submit" [disabled]="off"
      >Save</pl-button
    >
  `,
})
class HostComponent {
  off = false;
}

describe("wrapper components (Requirement 9.5)", () => {
  beforeAll(() => {
    initAngularTestEnvironment();
  });

  it("renders the Material button through pl-button and projects the label", () => {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.detectChanges();
    const button = (fixture.nativeElement as HTMLElement).querySelector(
      "pl-button button",
    ) as HTMLButtonElement;
    expect(button).not.toBeNull();
    expect(button.textContent).toContain("Save");
    expect(button.type).toBe("submit");
    expect(button.classList.contains("mat-mdc-outlined-button")).toBe(true);
  });

  it("disables the inner button", () => {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.componentInstance.off = true;
    fixture.detectChanges();
    const button = (fixture.nativeElement as HTMLElement).querySelector(
      "pl-button button",
    ) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
  });

  it("renders the Material card through pl-card and projects content", () => {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector("pl-card mat-card")).not.toBeNull();
    expect(root.querySelector("pl-card .body")?.textContent).toBe("Body");
  });
});
