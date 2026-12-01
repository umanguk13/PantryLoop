# ai-intelligence-service

FastAPI skeleton (PL-000 task 12). Suggestions and metadata only. No real provider yet; the stub returns "no suggestion" with zero confidence.
Not registered in Nx until task 13.

## Setup (Python 3.13)

```
uv venv --python 3.13 .venv
uv pip install --python .venv -e ".[dev]"
```

## Commands

```
.venv\Scripts\python -m pytest
.venv\Scripts\ruff check .
.venv\Scripts\ruff format --check .
.venv\Scripts\mypy
.venv\Scripts\python -m app.server
```

On macOS/Linux use `.venv/bin/` instead of `.venv\Scripts\`.

## Contract

`openapi.yaml` is hand-written and is the contract (`pnpm validate:openapi` lints it and checks the ErrorEnvelope). `tests/test_openapi_sync.py` checks it against the app's routes and real responses. FastAPI's own `/docs` and `/openapi.json` are disabled.

Environment: `SERVICE_NAME`, `PORT` (8000), `LOG_LEVEL`, `METRICS_ENABLED`, `AI_PROVIDER` (only `stub`), `AI_API_KEY`, `AI_TIMEOUT_MS` (skeleton default 5000).

## Open items

- PLATFORM_ADMIN cross-organization read of analysis history (`/api/v1/ai/analyses`) is deferred by Product Owner decision. Admins get 403. Pending the admin claim shape and the audit sink for cross-organization reads.
