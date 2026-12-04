# CI note: Python 3.13 for the AI service (input for task 20)

The AI service is an Nx project (`ai-intelligence-service`, `services/ai-intelligence-service/project.json`).
Its targets (`lint`, `typecheck`, `test`, `build`) call `tools/scripts/python/run.mjs`, which uses
`$PANTRYLOOP_PYTHON`, then `services/ai-intelligence-service/.venv`, then `python3`/`python` on PATH.

CI steps to add in task 20, before any `nx affected` call that can include the service:

```yaml
- uses: actions/setup-python@v5
  with:
    python-version-file: .python-version # contains 3.13
    cache: pip
    cache-dependency-path: services/ai-intelligence-service/pyproject.toml
- run: python -m pip install -e "services/ai-intelligence-service[dev]"
```

No venv is needed in CI: the wrapper falls back to the PATH interpreter installed by `setup-python`.
`nx affected -t lint typecheck test build` selects the service when files under its directory,
`libs/contracts` (implicit dependency, its tests read `libs/contracts/schemas`), or `.python-version` change.
