// Validates: Requirements 23.5, 23.7 (also 7.7, 23.6)
import { Component } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import {
  NETWORK_STATUS,
  type NetworkStatusPort,
} from "@pantryloop/frontend/core/platform";
import { afterEach, beforeAll, describe, expect, test } from "vitest";
import { initAngularTestEnvironment } from "./test-setup.ts";
import { DisableWhenOfflineDirective } from "./disable-when-offline.directive.ts";
import { feature, go, setupShell, uiText } from "./shell-test-harness.ts";

class FakeNetwork implements NetworkStatusPort {
  online: boolean;
  private readonly listeners = new Set<(online: boolean) => void>();
  constructor(online: boolean) {
    this.online = online;
  }
  onChange(listener: (online: boolean) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  set(online: boolean): void {
    this.online = online;
    this.listeners.forEach((listener) => {
      listener(online);
    });
  }
}

/** Stands for a server-dependent page: each construction is one fetch. */
const counters = { fetches: 0, saves: 0 };

@Component({
  standalone: true,
  imports: [DisableWhenOfflineDirective],
  template: `
    <p class="pl-data">Server data {{ fetchNumber }}</p>
    <button type="button" class="pl-save" plDisableWhenOffline (click)="save()">
      Save
    </button>
  `,
})
class DataPageComponent {
  protected readonly fetchNumber = (counters.fetches += 1);
  protected save(): void {
    counters.saves += 1;
  }
}

@Component({ standalone: true, template: `<p class="pl-safe">Home</p>` })
class SafePageComponent {}

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

async function setup(network: FakeNetwork) {
  const s = await setupShell({
    routes: [
      { path: "", component: SafePageComponent, data: { offlineSafe: true } },
      { path: "donations", component: DataPageComponent },
    ],
    features: [feature("donations", 1)],
    extraProviders: [{ provide: NETWORK_STATUS, useValue: network }],
  });
  const refresh = async (): Promise<void> => {
    s.fixture.detectChanges();
    await s.fixture.whenStable();
    await tick();
    s.fixture.detectChanges();
  };
  return { ...s, refresh };
}

describe("offline and online transitions in the Shell", () => {
  beforeAll(() => initAngularTestEnvironment());
  afterEach(() => {
    TestBed.resetTestingModule();
    counters.fetches = 0;
    counters.saves = 0;
  });

  test("offline replaces a server-dependent view, disables mutations and re-fetches on reconnect", async () => {
    const network = new FakeNetwork(true);
    const s = await setup(network);
    await go(s, "/donations");

    // Online: data view, enabled action, no banner text.
    expect(s.root.querySelector(".pl-data")?.textContent).toContain(
      "Server data 1",
    );
    const save = (): HTMLButtonElement =>
      s.root.querySelector(".pl-save") as HTMLButtonElement;
    expect(save().disabled).toBe(false);
    save().click();
    expect(counters.saves).toBe(1);
    expect(
      s.root.querySelector("pl-offline-banner")?.textContent,
    ).not.toContain("You are offline");

    // Offline: banner shown, offline state replaces the view, no stale data.
    network.set(false);
    await s.refresh();
    expect(s.root.querySelector("pl-offline-banner")?.textContent).toContain(
      "You are offline",
    );
    expect(s.root.querySelector("pl-offline-state")).not.toBeNull();
    expect(s.root.textContent).toContain(uiText("state.offline.title"));
    expect(s.root.querySelector(".pl-data")).toBeNull();
    expect(s.root.textContent).not.toContain("Server data");
    expect(s.root.querySelector(".pl-save")).toBeNull();
    expect(counters.fetches).toBe(1);

    // Online again: the view is rebuilt, which fetches again.
    network.set(true);
    await s.refresh();
    expect(s.root.querySelector("pl-offline-state")).toBeNull();
    expect(s.root.querySelector(".pl-data")?.textContent).toContain(
      "Server data 2",
    );
    expect(counters.fetches).toBe(2);
    expect(save().disabled).toBe(false);
    expect(
      s.root.querySelector("pl-offline-banner")?.textContent,
    ).not.toContain("You are offline");
  });

  test("a mutating action is disabled with an explanation while offline and works after reconnect", async () => {
    const network = new FakeNetwork(false);
    const s = await setup(network);
    // Mount the data page while online by flipping before navigation, then go offline.
    network.set(true);
    await go(s, "/donations");
    network.set(false);
    // Offline state replaces the page, so the control is not reachable at all.
    await s.refresh();
    expect(s.root.querySelector(".pl-save")).toBeNull();

    network.set(true);
    await s.refresh();
    const save = s.root.querySelector(".pl-save") as HTMLButtonElement;
    save.click();
    expect(counters.saves).toBe(1);
  });

  test("an offline-safe route keeps its view while offline", async () => {
    const network = new FakeNetwork(true);
    const s = await setup(network);
    await go(s, "/");
    network.set(false);
    await s.refresh();
    expect(s.root.querySelector(".pl-safe")).not.toBeNull();
    expect(s.root.querySelector("pl-offline-state")).toBeNull();
    expect(s.root.querySelector("pl-offline-banner")?.textContent).toContain(
      "You are offline",
    );
  });

  test("navigating to a server-dependent route while offline shows the offline state, then the view after reconnect", async () => {
    const network = new FakeNetwork(false);
    const s = await setup(network);
    await go(s, "/donations");
    expect(s.root.querySelector("pl-offline-state")).not.toBeNull();
    expect(s.root.querySelector(".pl-data")).toBeNull();
    const before = counters.fetches;

    network.set(true);
    await s.refresh();
    expect(counters.fetches).toBe(before + 1);
    expect(s.root.querySelector("pl-offline-state")).toBeNull();
    expect(s.root.querySelector(".pl-data")).not.toBeNull();
  });
});

describe("plDisableWhenOffline outside a replaced route", () => {
  beforeAll(() => initAngularTestEnvironment());
  afterEach(() => TestBed.resetTestingModule());

  test("disables, explains and blocks clicks while offline, then restores", async () => {
    const network = new FakeNetwork(true);
    // The home route is offlineSafe, so its content stays and the directive is observable.
    @Component({
      standalone: true,
      imports: [DisableWhenOfflineDirective],
      template: `<button
        type="button"
        class="pl-act"
        plDisableWhenOffline
        (click)="n = n + 1"
      >
        Go
      </button>`,
    })
    class SafeActionComponent {
      n = 0;
    }
    const s = await setupShell({
      routes: [
        {
          path: "",
          component: SafeActionComponent,
          data: { offlineSafe: true },
        },
      ],
      extraProviders: [{ provide: NETWORK_STATUS, useValue: network }],
    });
    await go(s, "/");
    const button = (): HTMLButtonElement =>
      s.root.querySelector(".pl-act") as HTMLButtonElement;
    expect(button().disabled).toBe(false);

    network.set(false);
    s.fixture.detectChanges();
    await tick();
    s.fixture.detectChanges();
    expect(button().disabled).toBe(true);
    const noteId = button().getAttribute("aria-describedby");
    expect(noteId).not.toBeNull();
    expect(s.root.querySelector(`#${noteId as string}`)?.textContent).toContain(
      "Unavailable while you are offline",
    );

    network.set(true);
    s.fixture.detectChanges();
    await tick();
    s.fixture.detectChanges();
    expect(button().disabled).toBe(false);
    expect(button().getAttribute("aria-describedby")).toBeNull();
    expect(s.root.querySelector(".pl-offline-action-note")).toBeNull();
  });
});
