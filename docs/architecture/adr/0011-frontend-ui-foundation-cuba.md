# ADR-0011: Frontend UI foundation: Angular Material or the CUBA Angular Theme

Status: The A2 CUBA target was superseded by the A3 clean-room decision; OD-F21 remains unverified.
Date: 2026-12-01
Change-control item: CC-PL001-01 (PL-001 design Amendment A1.1, requirements 38 to 42).

## Context

PL-001 decision OD-F3 chose Angular Material and the Angular CDK, wrapped by `libs/frontend/shared/ui`, as the component kit. Task 15.1 implemented it, and tasks 1 to 44 of PL-001 are complete.

The Product Owner's later brief names the CUBA Angular Theme as the mandatory primary UI foundation. Two primary foundations cannot coexist. Replacing or widening the UI kit changes an approved decision, so it needs explicit Product Owner approval under the change-control rule in `.kiro/steering/architecture.md`. `tech.md` does not name a UI kit, so the locked technology baseline table is not itself changed by this item.

The Product Owner supplied `angular.zip`; its static inspection is recorded in [the CUBA inspection report](../frontend-cuba-inspection.md). The archive remains outside the repository. Inspection found version/runtime conflicts, external runtime requests, direct browser storage, literal SCSS colors, and no verifiable license terms. No CUBA code or assets have been added.

The Product Owner initially selected option (a), adopt CUBA fully, on 2026-12-02. License evidence was reported unavailable; OD-F21 remains unresolved. In a later decision on 2026-12-02, the Product Owner chose the clean-room PantryLoop route instead: retain OD-F3 and use the existing requirements and Design_Tokens without CUBA material. This later choice supersedes the A2 target.

Locked and unchanged by this item: pnpm 12.5.1, Node 24, Angular 21.2.x, TypeScript 5.9.x.

## Why the change is requested

The Product Owner's brief makes CUBA the mandatory primary UI foundation. The implemented foundation is Angular Material. The spec must either adopt the brief, adapt it, or record an accepted exception.

## What each option touches

| Area         | Items                                                                                                                                                                                                                                                                                                                        |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Requirements | 5.2 and 5.3 (standalone, zoneless), 9.1 to 9.7 (tokens, themes, wrapper, contrast), 10.x (WCAG 2.2 AA), 13.6 and 13.9 (self-hosted fonts, 40 percent text expansion), 33.x (budgets), 4.8 (gallery excluded from production), 2.5 (no direct storage APIs), NFR-6 (no third-party runtime calls). Each remains a constraint. |
| Libraries    | `libs/frontend/shared/ui` (primary), `libs/frontend/shared/forms`, `libs/frontend/core/layout` (Shell), `apps/frontend/web` styles and build configuration. Feature libraries are unaffected because they import only `shared/ui` (Requirement 9.5).                                                                         |
| Tests        | 15.4 contrast test, 16.3 state component tests, 25.6 Shell tests, 28.7 bundle budgets, 28.8 gallery test, 42.3 axe E2E, 11.8 pseudo-locale, 3.6 template lint. Re-run unchanged after any foundation change.                                                                                                                 |
| Tasks        | 15.1 to 15.4, 16.x, 25.x, 28.7, 28.8. Completion status is not changed by this ADR.                                                                                                                                                                                                                                          |

## Alternatives

| Option                         | Description                                                                                                                                      | Inspection implications                                                                                                                                                                                                                     |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| (a) Adopt CUBA fully           | CUBA replaces Angular Material as the component and layout base inside `shared/ui`.                                                              | Not recommended: Angular 19/TypeScript 5.6 and Node 24 conflicts, zone-based detection, external requests, storage use, literal colors, unverified licensing/accessibility, and a failed starter-kit build require substantial remediation. |
| (b) CUBA as a reference        | Keep the Material kit and the wrapper. Reproduce CUBA's layout, navigation and visual language through Design_Tokens and `shared/ui` components. | Conditionally recommended if OD-F21 confirms rights for the intended use and the Product Owner accepts this interpretation under OD-F20. No CUBA source, styles, or assets should be copied.                                                |
| (c) Keep Material and document | No CUBA integration. Record the exception.                                                                                                       | Fallback if rights are absent or option (b) is declined. Requires explicit Product Owner acceptance of the exception.                                                                                                                       |

## Constraints any CUBA integration must meet

These come from design Amendment A1.4 and apply to options (a) and (b).

- All CUBA imports live inside `libs/frontend/shared/ui` and the styles referenced by `apps/frontend/web`. Feature libraries never import them (Requirements 9.5, 42.2).
- Boundary rules and restricted-import rules (Requirement 2) stay unchanged. CUBA code must not use `localStorage`, `document.cookie` or `window.open` outside `core/platform`.
- No runtime request to a third-party host. Fonts and icon sets are self-hosted and subset (Requirement 13.6, NFR-6).
- Component stylesheets use Design_Tokens only. CUBA theme variables are mapped into tokens in one file (Requirement 9.1).
- Angular stays 21.2.x. If CUBA needs another major version, that goes through OD-F1 change control.
- Nx tags, `project.json` targets and the Library Catalogue are updated in the same change (Requirement 1.5).
- Dependency additions stay in the pnpm catalog and `pnpm install --frozen-lockfile` keeps passing (Requirement 42.3).

## Decision

The current Product Owner decision is to retain Angular Material under OD-F3 and implement only an original PantryLoop layout using existing requirements and Design_Tokens. The earlier A2 selection of full CUBA adoption is superseded. No CUBA code, styles, assets, dependencies, distinctive layout or source-derived design details are used. OD-F21 remains unverified; this ADR makes no claim about CUBA rights.

The inspection report compares the three options on correctness against existing requirements, accessibility, bundle size, licensing, effort, and reversibility. Its findings remain historical context; the current layout work is independent of the CUBA archive.

## Interim rules (Requirements 38.3 and 39.4)

For the current implementation:

- Angular Material remains the deployed foundation and the clean-room layout uses PantryLoop's existing tokens.
- No CUBA code, style, asset, dependency or theme-specific layout is added to any project.
- `pnpm test:frontend-ui-foundation-guard` (`tools/scripts/frontend-ui-foundation-guard.test.mjs`) continues to prevent CUBA package/asset references and verifies that `shared/ui` retains Angular Material.
- Any future CUBA proposal requires a new Product Owner decision and authoritative rights evidence before using CUBA material.

## Consequences

- The initial A2 option (a) and its migration list are historical. A3 records the superseding clean-room decision and leaves the original OD-F3 text unchanged.
- The current design-system document describes the deployed Material foundation and token-based PantryLoop layout; the earlier CUBA role mapping is historical only.
- No CUBA license is inferred. OD-F21 remains open for any future use of the theme.

## Open points

- Authoritative licence terms are still needed before any future CUBA source, assets or styles can be used; package metadata and the inspected archive do not establish redistribution or shipping rights.
- The current OD-F20 implementation target is the clean-room route on OD-F3; the earlier option (a) target was superseded in A3.
