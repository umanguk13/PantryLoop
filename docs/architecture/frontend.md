# Frontend Architecture

This document records how the PantryLoop Angular application is built. It is extended task by task. Sections not yet written are listed under [Planned sections](#planned-sections).

## State management

Requirements 12.1, 12.2, 12.4 and 12.5 of the PL-001 spec.

### Default approach: signals in injectable services

Client state lives in Angular signals held by injectable services. PL-001 does not use a global store library.

Scope each service to the smallest owner that needs the state:

| Scope   | How it is provided                               | Use for                                                                           |
| ------- | ------------------------------------------------ | --------------------------------------------------------------------------------- |
| Root    | `providedIn: "root"`                             | State shared by the whole app (for example the session and the active locale).    |
| Feature | Providers of the feature's lazy route group      | State shared by the screens of one feature.                                       |
| Route   | `providers` on a single route, or on a component | State that must start fresh each time the route is entered and be discarded after |

Conventions:

- A service owns its writable signals as private members and exposes `asReadonly()` signals or `computed()` values. Components never receive a `WritableSignal`.
- Components read state and call service methods. They do not mutate signals that belong to a service.
- Derived values use `computed()`. Use `effect()` only for side effects outside the signal graph.
- State is plain data. Do not put private addresses, contact details or tokens in client state that outlives the screen that needs them.

### Server state

Server state is fetched through the API client, never with `HttpClient` directly, and exposed to components as read-only signals with three explicit parts: loading, error and value.

The client is `ApiClient` in `libs/frontend/core/api`. Inject it with the `API_CLIENT` token (the class itself is not an injectable provider). Its `get`, `post`, `put`, `patch` and `delete` methods resolve with the 2xx response and reject with an `ApiError` (`libs/frontend/shared/models`, `ApiError` with `kind` and the stable error code). Mutating calls must pass an idempotency argument.

#### Recommended `ResourceState<T>` shape

The repository does not define a shared `ResourceState<T>` yet. This is the recommended shape. A feature may declare it locally until a shared type is agreed. If more than one feature needs it, move it to `libs/frontend/shared/models` rather than copying it.

```ts
import type { ApiError } from "@pantryloop/frontend/shared/models";

export type ResourceState<T> =
  | { readonly status: "idle" }
  | { readonly status: "loading"; readonly previous?: T }
  | {
      readonly status: "error";
      readonly error: ApiError;
      readonly previous?: T;
    }
  | { readonly status: "value"; readonly value: T };
```

Rules for this shape:

- One discriminated union, so a component cannot read a value while the state is `error`.
- `previous` carries the last good value during a reload or after a failed reload, so a screen can keep showing data. Omit it when the data must not stay visible (for example after an organization change, or for disclosure responses).
- The error is the normalized `ApiError`. Components show the translated message for its code, never a raw server message.
- Cancel in-flight requests when the owner is destroyed or the route changes, using `abortOnDestroy` and `abortOnNavigation` from `core/api`. A cancelled request does not become an `error` state.

A service exposes the state like this:

```ts
@Injectable()
export class ExampleListService {
  private readonly api = inject(API_CLIENT);
  private readonly state = sessionScopedSignal<ResourceState<readonly Item[]>>(
    { status: "idle" },
    "ExampleListService.state",
  );

  readonly list = this.state.asReadonly();

  async load(): Promise<void> {
    const previous = this.currentValue();
    this.state.set({ status: "loading", ...(previous && { previous }) });
    try {
      const response = await this.api.get<Page<Item>>("/examples");
      this.state.set({ status: "value", value: response.body.items });
    } catch (caught) {
      this.state.set({ status: "error", error: caught as ApiError });
    }
  }
}
```

The example is illustrative and is not compiled. Check the `ApiResponse` field names in `libs/frontend/core/api/src/api-client.ts` before copying it.

### Session-scoped state

State that belongs to the signed-in user or to the active organization is Session_Scoped_State. It must be cleared when the session ends or the active organization changes, so one user's data never shows to the next user or under another organization.

`SessionScope` is a root-provided registry in `libs/frontend/core/auth/src/session-scope.ts`. It holds clear functions and their names. Nothing else.

Register state in one of two ways:

- `sessionScopedSignal(initial, name?, options?)` returns a `WritableSignal` that resets to `initial` when the scope is cleared. Use it for a single value or a `ResourceState`.
- `registerSessionScoped(name, clearFn, options?)` registers any clear function, for state that is not one signal (several signals, a cache, a timer). It returns an unregister function.

Both must run in an injection context, or receive `scope` and `destroyRef` in the options. The registration is removed when the owner is destroyed, so route-scoped services do not leak entries.

When it is cleared:

| Trigger                           | Clear reason          | Source                                                                                                         |
| --------------------------------- | --------------------- | -------------------------------------------------------------------------------------------------------------- |
| Explicit sign-out                 | `signOut`             | `ON_SESSION_CLEARED`, called with the auth transition reason `signedOut`                                       |
| Session ends for any other reason | `sessionEnded`        | `ON_SESSION_CLEARED`, called with any other auth transition reason                                             |
| Active organization changes       | `organizationChanged` | `ON_ORGANIZATION_CHANGED`, called by `DefaultAuthAdapter.switchOrganization` before the new context is fetched |

`clearAll` runs every registered function. One failing function does not stop the others, and `clearAll` never rejects. A failure is reported by registration name only, never by message, so error text cannot leak user data into logs.

Give each registration a stable, unique `name`. It is the only identifier in a failure report.

A service that holds user data and is not registered is a defect. Task 26.2 adds a test that fails in that case.

### No persistence

Server state and Session_Scoped_State are never written to `localStorage`, `sessionStorage`, IndexedDB, Cache Storage, Capacitor Preferences, Electron storage or any other browser or native storage. They live in memory and are lost on reload. This is deliberate: persisted data would outlive sign-out and could expose private data. The service worker is configured the same way (it caches versioned static assets only).

### When to use NgRx SignalStore

A feature may adopt NgRx SignalStore only when plain signals in services no longer fit. The criteria are:

1. **Cross-route shared state with several writers.** State is read and changed from more than one route or feature, by more than one writer, and ordering or conflicting updates have caused or would cause defects.
2. **Event-sourced local workflows.** A local workflow is best modelled as a sequence of events applied to state (for example a multi-step flow with undo, replay or a log of user actions).

These are not reasons to adopt it: a preference for the library, a large component, state that is only read in several places, or a single writer.

Before adoption:

- A recorded decision (an ADR in `docs/architecture/adr/`) is required. It names the feature, states which criterion applies, explains why signals in a service are not enough, lists the alternatives considered, and describes how the store is registered with `SessionScope` if it holds Session_Scoped_State.
- The ADR is accepted before the store is merged.
- A store that holds user or organization data is registered with `SessionScope` like any other session-scoped state, and is not persisted.

ADR-0009 (frontend state management, i18n library and PWA caching policy) is planned in task 47.4 and will record the baseline decision to use signals in services. A feature that adopts SignalStore needs its own decision record, or an amendment to ADR-0009, as the Product Owner directs. The path is not fixed yet, so link it here once it exists.

## Planned sections

These sections are not written yet. Each is added by the task named.

| Section                                                                                               | Added by  |
| ----------------------------------------------------------------------------------------------------- | --------- |
| Architecture summary, Library Catalogue, routing, forms, translation and platform adapter conventions | Task 47.2 |
| Manual accessibility release checklist                                                                | Task 47.2 |
| Storybook decision and the criteria that would reopen it                                              | Task 47.2 |
