# Frontend Design System

This document describes the design system of the PantryLoop Angular application: the Design_Tokens, the exported components of `libs/frontend/shared/ui`, the accessibility rules that apply to them, the status of brand assets and the UI foundation in force. It answers PL-001 Requirement 41.

A check keeps this document complete. `tools/scripts/design-system-doc.test.mjs` (`pnpm test:design-system-doc`, also part of `nx test shared-ui`) fails when an exported `*Component` class of `libs/frontend/shared/ui` is not named here. It does not check that the descriptions are correct. When you change a component, update its section in the same change.

## UI foundation in force

**Deployed foundation:** Angular Material and the Angular CDK, wrapped by `libs/frontend/shared/ui`, remain in the running application under original decision OD-F3.

**Current Product Owner direction:** The earlier A2 selection of full CUBA adoption was superseded by the A3 clean-room decision on 2026-12-02. Keep Angular Material and the existing shared wrapper; implement original PantryLoop layout styling from existing requirements and Design_Tokens only. No CUBA source, assets, styles, dependencies, distinctive layout or source-derived design details are used. OD-F21 remains unverified for any future CUBA use. See [ADR-0011](adr/0011-frontend-ui-foundation-cuba.md) and the [inspection report](frontend-cuba-inspection.md).

`pnpm test:frontend-ui-foundation-guard` prevents CUBA package/asset references and keeps the existing `shared/ui` Material imports. Only `libs/frontend/shared/ui` may import the UI foundation; feature libraries continue to use `@pantryloop/frontend/shared/ui` (Requirement 9.5).

### Current foundation mapping (Requirement 41.4)

The Angular Material bridge maps the existing component-kit roles to PantryLoop tokens. The clean-room Shell styling uses these same PantryLoop tokens directly.

| Material role                                                   | PantryLoop token mapping                                                 |
| --------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Primary and on-primary                                          | `--pl-color-primary`, `--pl-color-on-primary`                            |
| Primary/secondary containers, surface containers and background | `--pl-color-surface`, `--pl-color-surface-alt`, `--pl-color-on-surface`  |
| Error and on-error                                              | `--pl-color-error`, `--pl-color-on-error`                                |
| Tertiary                                                        | `--pl-color-info`                                                        |
| On-surface variant and outline roles                            | `--pl-color-text-muted`, `--pl-color-border`, `--pl-color-border-subtle` |
| Small, medium, large and full corners                           | `--pl-radius-sm`, `--pl-radius-md`, `--pl-radius-lg`, `--pl-radius-full` |
| Body, label and title font roles                                | `--pl-font-family-base`                                                  |

`material-bridge.css` is the implementation source for this mapping. No CUBA theme files or theme-specific layout are used.

## Design_Tokens

Source files are in `libs/frontend/shared/ui/src/tokens/` and `.../theme/`. Apps load them through `libs/frontend/shared/ui/src/styles.css`, which imports, in order: self-hosted fonts, `tokens.css`, `theme.css`, `material-bridge.css`.

Rules:

- Every token is a CSS custom property with the prefix `--pl-`.
- `tokens.css` and `theme.css` are the only files allowed to contain literal color values. A component stylesheet uses `var(--pl-*)` and never a literal color (Requirement 9.1).
- In inline style bindings use `token(name)` from `@pantryloop/frontend/shared/ui`, which returns `var(--pl-<name>)`.
- All color values are placeholders (see [Brand assets](#brand-assets-and-placeholder-status)).

| Group           | Tokens                                                                                                                                                                                                                                                                                               |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Color roles     | `--pl-color-primary`, `-primary-hover`, `-on-primary`, `-surface`, `-surface-alt`, `-on-surface`, `-text`, `-text-muted`, `-text-inverse`, `-border`, `-border-subtle`, `-focus-ring`, `-error`, `-on-error`, `-success`, `-warning`, `-info`, `-disabled`, `-disabled-surface`, `-scrim`, `-shadow` |
| Brand           | `--pl-brand-logo-url` (`none`: the shell renders a text wordmark), `--pl-brand-icon-set` (`"placeholder"`)                                                                                                                                                                                           |
| Spacing         | `--pl-space-0` to `--pl-space-8` (0, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4 rem)                                                                                                                                                                                                                           |
| Typography      | `--pl-font-family-base` (Noto Sans, Noto Sans Gujarati, then system fonts), `--pl-font-size-xs` to `-2xl`, `--pl-line-height-tight`, `-base`, `-loose`, `--pl-font-weight-regular`, `-medium`, `-bold`. Only weights 400 and 700 are self-hosted, so `medium` resolves to 700.                       |
| Radius          | `--pl-radius-none`, `-sm`, `-md`, `-lg`, `-full`                                                                                                                                                                                                                                                     |
| Elevation       | `--pl-elevation-0` to `--pl-elevation-3` (shadows built from `--pl-color-shadow`)                                                                                                                                                                                                                    |
| Motion          | `--pl-motion-duration-instant`, `-fast`, `-base`, `-slow`, `--pl-motion-easing-standard`, `-decelerate`, `-accelerate`                                                                                                                                                                               |
| Z-index         | `--pl-z-index-base`, `-sticky`, `-dropdown`, `-overlay`, `-modal`, `-toast`                                                                                                                                                                                                                          |
| Breakpoints     | `--pl-breakpoint-sm` 600px, `-md` 900px, `-lg` 1200px, `-xl` 1536px. A custom property cannot be used inside a `@media` condition, so code that needs a breakpoint reads `BREAKPOINTS` from `shared/ui` (`tokens.ts`). A test keeps the two in sync.                                                 |
| Material bridge | `material-bridge.css` maps the Angular Material system tokens (`--mat-sys-*`) onto `--pl-*` values, so wrapped Material components render from PantryLoop tokens. It holds no literal color.                                                                                                         |

### Themes

- Light is the default. `theme.css` defines the dark palette and selects it by `data-theme="dark"` on the `<html>` element, or by `prefers-color-scheme: dark` when no `data-theme` is set.
- `ThemeService` (root-provided) sets `data-theme` to `light` or `dark`. `mode` is `light`, `dark` or `system`. `setMode(mode)` applies the choice at once and then persists it. `init()` loads the saved choice at app start.
- Persistence goes through the `THEME_STORAGE` token. The app maps it to the platform preferences port under the key `THEME_PREFERENCE_KEY` (`theme`). `shared/ui` does not import `core/platform`. Only `light` or `dark` is stored, and `system` clears the stored value. The default storage keeps nothing.
- Forced colors: under `forced-colors: active`, color roles map to CSS system colors (`Canvas`, `CanvasText`, `Highlight`, `ButtonText`, `GrayText`, `LinkText`) and shadows are removed.
- Reduced motion: under `prefers-reduced-motion: reduce`, the fast, base and slow durations become 0ms and animations and transitions are effectively disabled.

### Contrast

`libs/frontend/shared/ui/src/tokens/contrast.test.ts` checks that foreground and background token pairs used for text reach 4.5:1 and pairs used for large text or interface components reach 3:1 (Requirement 9.7). A new token pair used for text must be added to that test.

## Components

All exported components are standalone, use `ChangeDetectionStrategy.OnPush` and use only Design_Tokens for color, spacing and type. Components do not call the network, read the session or touch browser storage.

Component text never comes from a string literal. Text is projected content (the caller translates it) or a translation key passed to the component, resolved through the `UI_TRANSLATE` token. `shared/ui` may not import `core/i18n`, so the app provides `UI_TRANSLATE` (one function from key to text). The default returns the key unchanged, which keeps tests safe.

State components share one internal layout (`StateLayoutComponent`, not exported). They differ in the ARIA role of the region and in their inputs.

`StateVariant` (`card`, `list`, `page`) controls spacing and alignment only:

| Variant | Use                                                                 |
| ------- | ------------------------------------------------------------------- |
| `card`  | Default. A bordered, rounded panel inside a page.                   |
| `list`  | A single row in a list, aligned to the start, with a bottom border. |
| `page`  | The whole content area. Minimum height of 50vh and larger padding.  |

### ButtonComponent

Selector `pl-button`. Wraps the Material button, so feature code never imports the kit.

| Input      | Values                         | Default   |
| ---------- | ------------------------------ | --------- |
| `variant`  | `primary`, `secondary`, `text` | `primary` |
| `type`     | `button`, `submit`, `reset`    | `button`  |
| `disabled` | boolean                        | `false`   |

States: default, hover and pressed (drawn by the Material state layer), keyboard focus (2px `--pl-color-focus-ring` outline with a 2px offset), disabled.

Usage rules:

- The label is projected content and must come from a translation key.
- One `primary` button per view for the main action. Use `secondary` for the alternative and `text` for low-emphasis actions.
- Set `type="submit"` only for a form's submit button. Pair a form submit with the `SubmitGuard` from `shared/forms` so a double click does not send two requests.
- Minimum target size is 24 by 24 CSS pixels (WCAG 2.2, 2.5.8). Do not shrink it.
- A button with an icon and no text needs an accessible name. Do not use a button for navigation. Use a link.
- The component has no output. Bind `(click)` on `<pl-button>`, as the state components do.

### CardComponent

Selector `pl-card`. Wraps the Material card in its outlined appearance. Content is projected.

| Input      | Values  | Default |
| ---------- | ------- | ------- |
| `elevated` | boolean | `false` |

States: default (elevation 1) and elevated (elevation 2).

Usage rules:

- A card groups related content. It is not interactive by itself and has no role. Put a heading inside it when the card is a distinct region.
- Do not nest cards.
- Do not put private addresses, phone numbers or emails in a card that is shown in a list view or marketplace view. Public and private location data stay separate (`security.md`).

### LoadingStateComponent

Selector `pl-loading-state`. Shows a progress indicator and a label.

| Input      | Meaning                                                   | Default                          |
| ---------- | --------------------------------------------------------- | -------------------------------- |
| `labelKey` | Translation key for the visible label and accessible name | `LOADING_LABEL_KEY`              |
| `delayMs`  | Milliseconds before the indicator appears. 0 shows it now | `DEFAULT_LOADING_DELAY_MS` (200) |
| `variant`  | `StateVariant`                                            | `card`                           |

States: waiting (region present, nothing visible, so quick requests do not flash) and visible (indicator and label).

Accessibility: the region has `role="status"` and `aria-busy="true"` for as long as the component exists. The spinner carries the same accessible name as the visible label.

Usage rules: show it while a request is in flight and no earlier value exists. Remove it as soon as the request settles. Use `[delayMs]="0"` only when the user just asked for the action and expects feedback.

### EmptyStateComponent

Selector `pl-empty-state`. For a successful request with zero items.

| Input            | Meaning                                 | Default |
| ---------------- | --------------------------------------- | ------- |
| `titleKey`       | Required. Translation key for the title | none    |
| `descriptionKey` | Optional translation key for the text   | empty   |
| `variant`        | `StateVariant`                          | `card`  |
| `headingLevel`   | `aria-level` of the title               | 2       |

States: title only, or title with description. Content projected into the component appears below the text (for example a call-to-action button).

Accessibility: `role="region"` labelled by the title, described by the description.

Usage rules: use it only after a successful load that returned nothing. Do not use it for an error or for a filtered view that the user can clear without explanation. Say what the user can do next.

### ErrorStateComponent

Selector `pl-error-state`. Shows a normalized `ApiError`.

| Input           | Meaning                              | Default           |
| --------------- | ------------------------------------ | ----------------- |
| `error`         | Required. The normalized `ApiError`  | none              |
| `titleKey`      | Translation key for the title        | `ERROR_TITLE_KEY` |
| `retryLabelKey` | Translation key for the retry button | `RETRY_LABEL_KEY` |
| `variant`       | `StateVariant`                       | `card`            |
| `headingLevel`  | `aria-level` of the title            | 2                 |

Output: `retry`, emitted when the user activates the retry button.

States: retryable (shows the retry button) and not retryable (no button). The retry button appears only when `error.retryable` is true.

Accessibility: `role="alert"`, so assistive technology announces it when it appears.

Usage rules:

- The message comes only from `error.i18nKey`. The component never renders the server message, status, code, details or correlation ID, so none of them can leak private data.
- On retry, call the same operation again with the same idempotency key for a write that was not confirmed.
- Use `ForbiddenStateComponent` for a 403, not this component.

### OfflineStateComponent

Selector `pl-offline-state`. Shown when the device has no connection and no data can be loaded.

| Input            | Meaning                              | Default                   |
| ---------------- | ------------------------------------ | ------------------------- |
| `titleKey`       | Translation key for the title        | `OFFLINE_TITLE_KEY`       |
| `descriptionKey` | Translation key for the description  | `OFFLINE_DESCRIPTION_KEY` |
| `retryLabelKey`  | Translation key for the retry button | `RETRY_LABEL_KEY`         |
| `showRetry`      | Show the retry button                | `false`                   |
| `variant`        | `StateVariant`                       | `card`                    |
| `headingLevel`   | `aria-level` of the title            | 2                         |

Output: `retry`.

States: without retry and with retry (`showRetry` is true).

Accessibility: `role="status"`, a polite announcement.

Usage rules: the offline state never shows previously fetched donation, reservation, pickup or delivery data, because the service worker caches no API data (ADR-0009). Disable write actions while offline instead of queueing them.

### ForbiddenStateComponent

Selector `pl-forbidden-state`. The in-place state for a 403 `FORBIDDEN` (Requirement 17.4).

| Input            | Meaning                             | Default                     |
| ---------------- | ----------------------------------- | --------------------------- |
| `titleKey`       | Translation key for the title       | `FORBIDDEN_TITLE_KEY`       |
| `descriptionKey` | Translation key for the description | `FORBIDDEN_DESCRIPTION_KEY` |
| `variant`        | `StateVariant`                      | `card`                      |
| `headingLevel`   | `aria-level` of the title           | 2                           |

States: one state. Projected content appears below the text.

Accessibility: `role="alert"`.

Usage rules: render it in place. Do not redirect to login. The default text does not say whether the resource exists. Do not override it with text that does.

## Accessibility rules

These are the rules of Requirement 10 as they apply to components. The target is WCAG 2.2 level AA.

1. **Keyboard.** Every interactive component works with the keyboard alone and shows a visible focus indicator. The indicator uses `--pl-color-focus-ring` and must not be hidden by a sticky header or footer.
2. **Target size.** Every interactive target is at least 24 by 24 CSS pixels.
3. **Contrast.** Text pairs reach 4.5:1 and large-text and interface pairs reach 3:1. `contrast.test.ts` checks the token pairs. Never carry meaning by color alone.
4. **Names and roles.** Use native elements first. An icon-only control needs an accessible name from a translation key. State components set the role listed above.
5. **Form fields** (`shared/forms`). A field with an error is associated with its message through `aria-describedby`, sets `aria-invalid`, and on submit focus moves to the first invalid field.
6. **Headings.** State components render the title as a paragraph with `role="heading"` and an `aria-level` taken from `headingLevel`. Set the level to fit the page outline.
7. **Motion.** No animation is essential. Durations drop to zero under `prefers-reduced-motion`.
8. **Forced colors.** Do not set colors that fight the forced-colors mapping. Keep borders and focus outlines, which remain visible in that mode.
9. **Language and layout.** Text may grow by 40 percent in translation and must reflow at 320 CSS pixels and 200 percent zoom without loss. Gujarati and Devanagari glyphs need the self-hosted fonts. Use logical properties (`inline`, `block`) for spacing where direction can matter.
10. **Automation and manual gate.** The E2E suite runs axe on each route state and fails on serious or critical violations (Requirement 10.8). The manual release checklist is in [frontend.md](frontend.md#manual-accessibility-release-checklist).

## Brand assets and placeholder status

The Product Owner has not supplied brand assets (OD-F15). Every logo, icon and color value is a placeholder. The machine-readable list is `libs/frontend/shared/ui/src/tokens/brand-placeholders.json`. A test keeps it in sync with `tokens.css` and `theme.css`.

| Asset                              | Status      | Where                                                                            |
| ---------------------------------- | ----------- | -------------------------------------------------------------------------------- |
| Logo                               | Placeholder | `--pl-brand-logo-url: none`. The shell renders a text wordmark.                  |
| Icon set                           | Placeholder | `--pl-brand-icon-set: "placeholder"`                                             |
| Palette, light and dark            | Placeholder | Every `--pl-color-*` token in `tokens.css` and `theme.css`                       |
| Typefaces                          | Interim     | Noto Sans and Noto Sans Gujarati, self-hosted (SIL OFL 1.1). Not a brand choice. |
| PWA icons (192, 512, maskable 512) | Placeholder | `apps/frontend/web/public/icons/placeholder-icon-*.png`                          |

When the Product Owner supplies brand assets, apply them only through the Design_Tokens and the manifest, then change the status of each asset to `final` in `brand-placeholders.json` and update this table (Requirement 41.3). Do not hard-code a brand color or logo in a component. Do not claim a brand identity before then.
