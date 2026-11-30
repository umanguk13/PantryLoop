# libs/frontend/features

Each business feature lives in `libs/frontend/features/<name>` as its own Nx library tagged `type:lib`, `scope:frontend`, `layer:feature`, `feature:<name>`. A feature exports only its `routes` and public types from `src/index.ts`, may depend on `core/*` and `shared/*`, and never on another `feature:<name>`.

No feature code exists in PL-001. Later specs create features with the `frontend-feature` generator (`tools/generators/frontend-feature`).
