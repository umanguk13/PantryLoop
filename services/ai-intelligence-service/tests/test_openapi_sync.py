"""The hand-written openapi.yaml must match the app and the real responses (PL-005 task 14.2).

Three checks:
1. Operation IDs, methods and paths match the generated FastAPI schema. No route is undocumented.
2. Real responses (success, 4xx, 429 with Retry-After, 503) from in-memory-double apps validate
   against the response schemas and headers in the file. The error codes produced are exactly the
   ones documented per response.
3. Parameters agree with behavior. Idempotency-Key is `required: true` in the file but optional in
   the generated schema, on purpose: a missing key is a domain error (400 IDEMPOTENCY_KEY_REQUIRED),
   not a framework 422.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from typing import Any

import pytest
import yaml
from fastapi import FastAPI
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient
from jsonschema import Draft202012Validator

from app.api.analysis_routes import router as analysis_router
from app.api.confirmation_routes import router as confirmation_router
from app.api.history_routes import router as history_router
from app.api.operations import router as operations_router
from app.core.auth import InMemoryAuthVerifier
from app.core.config import Settings
from app.main import create_app
from app.providers.chain import BackoffPolicy
from app.providers.stub import StubProvider
from app.schemas.analysis import (
    AiAnalysisRecord,
    Confirmation,
    UsageMetadata,
)
from app.schemas.suggestion import ListingSuggestion, SuggestedItem
from app.services.analysis_orchestrator import AnalysisOrchestrator
from app.services.confirmation import ConfirmationService
from app.services.image_reference import InMemoryImageReferenceValidator
from app.services.quota import InMemoryQuotaGate
from tests.conftest import SERVICE_ROOT
from tests.test_analysis_routes import (
    BODIES,
    ORG,
    USER,
    _authed_app,
    _body,
    _DownProvider,
    _MemoryIdempotency,
    _policy,
    _use_provider,
)
from tests.test_confirmation_service import ANALYSIS
from tests.test_confirmation_service import MemoryRepo as ConfirmationRepo
from tests.test_history_routes import T0, _record
from tests.test_history_routes import _MemoryRepo as HistoryRepo

SPEC: dict[str, Any] = yaml.safe_load((SERVICE_ROOT / "openapi.yaml").read_text(encoding="utf-8"))
AI_PREFIX = "/api/v1/ai"
IDEMPOTENCY_HEADER = "Idempotency-Key"
_CODE = re.compile(r"\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b|\b[A-Z]{6,}\b")


def _convert(node: Any) -> Any:
    """OpenAPI 3.0 schema to JSON Schema: `nullable: true` becomes an anyOf with null."""
    if isinstance(node, list):
        return [_convert(n) for n in node]
    if not isinstance(node, dict):
        return node
    converted = {k: _convert(v) for k, v in node.items() if k != "nullable"}
    if node.get("nullable") is True:
        return {"anyOf": [converted, {"type": "null"}]}
    return converted


COMPONENTS: dict[str, Any] = _convert(SPEC["components"])


def _operations(spec: dict[str, Any]) -> dict[tuple[str, str], str]:
    return {
        (path, method): op["operationId"]
        for path, item in spec["paths"].items()
        for method, op in item.items()
    }


def test_spec_operations_match_app_routes(app: FastAPI) -> None:
    assert _operations(SPEC) == _operations(app.openapi())


def test_every_app_route_is_documented() -> None:
    # `app.routes` only holds opaque included-router wrappers, so read the routers the app includes.
    documented = {(p, m.upper()) for p, m in _operations(SPEC)}
    routes = {
        (route.path, method)
        for router in (operations_router, analysis_router, history_router, confirmation_router)
        for route in router.routes
        if isinstance(route, APIRoute)
        for method in route.methods or set()
    }
    assert routes == documented


# ------------------------------------------------------------------ response validation


def _resolve(ref_or_node: dict[str, Any], section: str) -> dict[str, Any]:
    if "$ref" in ref_or_node:
        node: dict[str, Any] = SPEC["components"][section][ref_or_node["$ref"].rsplit("/", 1)[1]]
        return node
    return ref_or_node


def _declared_response(method: str, path: str, status: int) -> tuple[dict[str, Any], bool]:
    """The documented response for a status, and whether it is explicitly documented."""
    declared = SPEC["paths"][path][method.lower()]["responses"]
    explicit = str(status) in declared
    return _resolve(declared.get(str(status)) or declared["default"], "responses"), explicit


def _problems(res: Any, method: str, path: str, status: int) -> list[str]:
    response, explicit = _declared_response(method, path, status)
    problems: list[str] = []
    if path.startswith(AI_PREFIX) and not explicit:
        problems.append(f"status {status} is not explicitly documented")
    for name, header in response.get("headers", {}).items():
        if name not in res.headers:
            problems.append(f"header {name} missing")
            continue
        schema = _resolve(header, "headers")["schema"]
        value: Any = (
            int(res.headers[name]) if schema.get("type") == "integer" else res.headers[name]
        )
        problems += [
            f"header {name}: {e.message}" for e in Draft202012Validator(schema).iter_errors(value)
        ]
    content = response.get("content")
    if content is None:
        if res.content:
            problems.append("body must be empty")
        return problems
    media_type = res.headers["content-type"].split(";")[0]
    media = content.get(media_type)
    if media is None:
        return [*problems, f"content type {media_type} undocumented"]
    if media_type.endswith("json"):
        schema = {**_convert(media["schema"]), "components": COMPONENTS}
        problems += [e.message for e in Draft202012Validator(schema).iter_errors(res.json())]
    return problems


class DownProvider(StubProvider):
    async def is_ready(self) -> bool:
        return False


def test_operations_responses_conform_to_spec(settings: Settings) -> None:
    checks: list[tuple[str, int, Any]] = []
    app = create_app(settings)
    with TestClient(app) as client:
        checks.append(("/health", 200, client.get("/health")))
        checks.append(("/ready", 200, client.get("/ready")))
        checks.append(("/metrics", 200, client.get("/metrics")))
        checks.append(("/health", 404, client.get("/no-such-route")))
        checks.append(("/health", 405, client.post("/health")))
        app.state.shutting_down = True
        checks.append(("/ready", 503, client.get("/ready")))
    with TestClient(create_app(settings, DownProvider())) as client:
        checks.append(("/ready", 200, client.get("/ready")))
    with TestClient(create_app(Settings.from_env({"METRICS_ENABLED": "false"}))) as client:
        checks.append(("/metrics", 404, client.get("/metrics")))
    for path, status, res in checks:
        assert res.status_code == status, (path, status)
        assert _problems(res, "get", path, status) == [], (path, status)


# ----------------------------------------------------------------- the /api/v1/ai routes

Template = str


@dataclass(frozen=True)
class Seen:
    method: str
    template: Template
    res: Any


class Recorder:
    def __init__(self) -> None:
        self.seen: list[Seen] = []

    def call(
        self, client: TestClient, method: str, template: Template, url: str | None = None, **kw: Any
    ) -> Any:
        res = client.request(method, url or template, **kw)
        self.seen.append(Seen(method.lower(), template, res))
        return res


ANALYSIS_ROUTES = {name: f"{AI_PREFIX}/{name}" for name in BODIES}
ANALYSES = f"{AI_PREFIX}/analyses"
ANALYSIS_BY_ID = f"{AI_PREFIX}/analyses/{{analysis_id}}"
CONFIRMATION = f"{AI_PREFIX}/analyses/{{analysis_id}}/confirmation"
HISTORY_ID = "00000000-0000-4000-8000-000000000002"
UNKNOWN_ID = "55555555-5555-4555-8555-555555555555"


DEFAULT_TOKEN = "tok"  # noqa: S105 - test double
EXPIRED_TOKEN = "exp"  # noqa: S105 - test double


def _h(
    *, key: str | None = None, token: str | None = DEFAULT_TOKEN, role: str = "DONOR_ADMIN"
) -> dict[str, str]:
    headers = {
        "x-pl-membership": json.dumps({"organizationId": ORG, "role": role, "status": "ACTIVE"}),
        "x-correlation-id": "corr-1",
    }
    if token is not None:
        headers["Authorization"] = f"Bearer {token}"
    if key is not None:
        headers[IDEMPOTENCY_HEADER] = key
    return headers


def _rich_record() -> AiAnalysisRecord:
    """A record with every nullable field populated, so the schemas' non-null branches run."""
    item = SuggestedItem(name="Rice", confidence=0.9, uncertainty="none")
    return _record(2, ORG).model_copy(
        update={
            "image_reference_id": "img-1",
            "usage_metadata": UsageMetadata(
                input_units=1, output_units=2, estimated_cost=0.0, cost_currency="INR"
            ),
            "outcome": "suggested",
            "suggestion": ListingSuggestion(
                items=[item], overall_confidence=0.9, uncertainty="none", provider="stub"
            ),
            "confidence": 0.9,
            "uncertainty": "none",
            "confirmation": Confirmation(
                decision="edited_then_accepted",
                edited_fields=("name",),
                confirmed_by_user_id=USER,
                confirmed_at=T0,
            ),
        }
    )


def _configured_app(limit: int = 50) -> tuple[FastAPI, InMemoryImageReferenceValidator]:
    settings = Settings(policy=_policy(limit=limit))
    app = _authed_app(settings)
    verifier = InMemoryAuthVerifier()
    verifier.add_token(DEFAULT_TOKEN, USER)
    verifier.add_expired_token(EXPIRED_TOKEN)
    app.state.auth_verifier = verifier
    images = InMemoryImageReferenceValidator()
    store = _MemoryIdempotency()
    app.state.idempotency_store = store  # test-only handle to read the stored records
    app.state.orchestrator = AnalysisOrchestrator(
        settings=settings,
        quota=InMemoryQuotaGate(settings.policy.quota_policies or {}),
        idempotency=store,
        image_references=images,
        backoff=BackoffPolicy(base_delay_ms=0, factor=1.0, max_delay_ms=0),
    )
    app.state.orchestrator_error = None
    app.state.analysis_repository = HistoryRepo([_record(1, ORG), _rich_record()])
    app.state.confirmation_service = ConfirmationService(ConfirmationRepo())
    return app, images


def _exercise_main(rec: Recorder) -> None:
    app, images = _configured_app()
    names = list(ANALYSIS_ROUTES)
    with TestClient(app) as client:
        for i, name in enumerate(names):
            url = ANALYSIS_ROUTES[name]
            body = _body(name, images)
            assert (
                rec.call(client, "POST", url, json=body, headers=_h(key=f"ok-{name}")).status_code
                == 200
            )
            assert rec.call(client, "POST", url, json=body, headers=_h()).status_code == 400
            assert (
                rec.call(client, "POST", url, json=body, headers=_h(token=None)).status_code == 401
            )
            assert (
                rec.call(
                    client, "POST", url, json=body, headers=_h(token=EXPIRED_TOKEN)
                ).status_code
                == 401
            )
            ngo = _h(key="k", role="NGO_ADMIN")
            assert rec.call(client, "POST", url, json=body, headers=ngo).status_code == 403
            assert rec.call(client, "POST", url, json={}, headers=_h(key="k")).status_code == 422
            long_key = _h(key="x" * 256)
            assert rec.call(client, "POST", url, json=body, headers=long_key).status_code == 422
            # Reusing a key on another operation is IDEMPOTENCY_KEY_REUSED.
            other = names[(i + 1) % len(names)]
            reuse = _h(key=f"reuse-{name}")
            rec.call(
                client, "POST", ANALYSIS_ROUTES[other], json=_body(other, images), headers=reuse
            )
            assert rec.call(client, "POST", url, json=body, headers=reuse).status_code == 422
        bad_ref = {"image_reference": "bogus"}
        bad = rec.call(
            client,
            "POST",
            ANALYSIS_ROUTES["analyze-food-image"],
            json=bad_ref,
            headers=_h(key="bad"),
        )
        assert bad.status_code == 422

        page = rec.call(client, "GET", ANALYSES, params={"limit": 1}, headers=_h())
        assert page.status_code == 200 and page.json()["nextCursor"] is not None
        assert rec.call(client, "GET", ANALYSES, headers=_h()).json()["nextCursor"] is None
        assert rec.call(client, "GET", ANALYSES, headers=_h(token=None)).status_code == 401
        assert rec.call(client, "GET", ANALYSES, headers=_h(role="NGO_ADMIN")).status_code == 403
        bad_cursor = {"cursor": "!!!"}
        assert rec.call(client, "GET", ANALYSES, params=bad_cursor, headers=_h()).status_code == 422

        for analysis_id, status in (
            (HISTORY_ID, 200),
            ("00000000-0000-4000-8000-000000000001", 200),
        ):
            url = ANALYSIS_BY_ID.format(analysis_id=analysis_id)
            assert rec.call(client, "GET", ANALYSIS_BY_ID, url, headers=_h()).status_code == status
        for missing in (UNKNOWN_ID, "nope"):
            url = ANALYSIS_BY_ID.format(analysis_id=missing)
            assert rec.call(client, "GET", ANALYSIS_BY_ID, url, headers=_h()).status_code == 404
        url = ANALYSIS_BY_ID.format(analysis_id=HISTORY_ID)
        assert (
            rec.call(client, "GET", ANALYSIS_BY_ID, url, headers=_h(token=None)).status_code == 401
        )
        ngo_get = rec.call(client, "GET", ANALYSIS_BY_ID, url, headers=_h(role="NGO_ADMIN"))
        assert ngo_get.status_code == 403

        confirm = CONFIRMATION.format(analysis_id=ANALYSIS)
        accept = {"decision": "accepted"}
        assert (
            rec.call(client, "POST", CONFIRMATION, confirm, json=accept, headers=_h()).status_code
            == 201
        )
        assert (
            rec.call(client, "POST", CONFIRMATION, confirm, json=accept, headers=_h()).status_code
            == 409
        )
        missing_url = CONFIRMATION.format(analysis_id=UNKNOWN_ID)
        res = rec.call(client, "POST", CONFIRMATION, missing_url, json=accept, headers=_h())
        assert res.status_code == 404
        res = rec.call(client, "POST", CONFIRMATION, confirm, json={}, headers=_h())
        assert res.status_code == 422
        res = rec.call(client, "POST", CONFIRMATION, confirm, json=accept, headers=_h(token=None))
        assert res.status_code == 401
        res = rec.call(
            client, "POST", CONFIRMATION, confirm, json=accept, headers=_h(role="NGO_ADMIN")
        )
        assert res.status_code == 403


def _exercise_quota(rec: Recorder) -> None:
    app, images = _configured_app(limit=1)
    with TestClient(app) as client:
        for name, url in ANALYSIS_ROUTES.items():
            body = _body(name, images)
            assert (
                rec.call(client, "POST", url, json=body, headers=_h(key=f"a-{name}")).status_code
                == 200
            )
            res = rec.call(client, "POST", url, json=body, headers=_h(key=f"b-{name}"))
            assert res.status_code == 429
            assert int(res.headers["retry-after"]) >= 1


def _exercise_provider_failure(rec: Recorder, monkeypatch: pytest.MonkeyPatch) -> None:
    app, images = _configured_app()
    with monkeypatch.context() as patch:
        _use_provider(patch, _DownProvider())
        with TestClient(app) as client:
            for name, url in ANALYSIS_ROUTES.items():
                res = rec.call(client, "POST", url, json=_body(name, images), headers=_h(key=name))
                # A provider failure is a 200 with an uncertainty result, never an HTTP error.
                assert res.status_code == 200
                assert res.json()["result"]["uncertainty"] == "provider_unavailable"


def _exercise_unavailable(rec: Recorder) -> None:
    # No database: every route that needs the store gives the stable 503.
    app = _authed_app(Settings(policy=_policy()))
    with TestClient(app) as client:
        for name, url in ANALYSIS_ROUTES.items():
            res = rec.call(
                client,
                "POST",
                url,
                json=BODIES.get(name) or {"image_reference": "x"},
                headers=_h(key="k"),
            )
            assert res.status_code == 503
        assert rec.call(client, "GET", ANALYSES, headers=_h()).status_code == 503
        url = ANALYSIS_BY_ID.format(analysis_id=HISTORY_ID)
        assert rec.call(client, "GET", ANALYSIS_BY_ID, url, headers=_h()).status_code == 503
        url = CONFIRMATION.format(analysis_id=ANALYSIS)
        res = rec.call(
            client, "POST", CONFIRMATION, url, json={"decision": "accepted"}, headers=_h()
        )
        assert res.status_code == 503
    # Database configured but the backoff policy is unset: POLICY_NOT_CONFIGURED.
    unset = Settings(
        policy=_policy().model_copy(update={"provider_backoff": None}),
        database_url="postgresql://ai_rt:pw@localhost:5432/db",  # type: ignore[arg-type]
    )
    with TestClient(_authed_app(unset)) as client:
        for name, url in ANALYSIS_ROUTES.items():
            res = rec.call(
                client,
                "POST",
                url,
                json=BODIES.get(name) or {"image_reference": "x"},
                headers=_h(key="k"),
            )
            assert res.status_code == 503


@pytest.fixture
def observed(monkeypatch: pytest.MonkeyPatch) -> list[Seen]:
    rec = Recorder()
    _exercise_main(rec)
    _exercise_quota(rec)
    _exercise_provider_failure(rec, monkeypatch)
    _exercise_unavailable(rec)
    return rec.seen


def test_ai_responses_conform_to_spec(observed: list[Seen]) -> None:
    failures = {
        (s.method, s.template, s.res.status_code): problems
        for s in observed
        if (problems := _problems(s.res, s.method, s.template, s.res.status_code))
    }
    assert failures == {}


def _codes(text: str) -> set[str]:
    return set(_CODE.findall(text))


def _error_code(res: Any) -> str | None:
    body = res.json() if res.content else {}
    code = body.get("error", {}).get("code") if isinstance(body, dict) else None
    return code if isinstance(code, str) else None


def test_documented_error_codes_are_the_ones_produced(observed: list[Seen]) -> None:
    produced: dict[tuple[str, str, int], set[str]] = {}
    for s in observed:
        code = _error_code(s.res)
        if code is not None:
            produced.setdefault((s.method, s.template, s.res.status_code), set()).add(code)
    # Every code a route produced is named in that response's description.
    for (method, template, status), codes in produced.items():
        response, _ = _declared_response(method, template, status)
        assert codes <= _codes(response["description"]), (method, template, status, codes)
    # Every code named in an explicitly documented /api/v1/ai error response is produced.
    documented: dict[tuple[str, str, int], set[str]] = {}
    for path, item in SPEC["paths"].items():
        if not path.startswith(AI_PREFIX):
            continue
        for method, operation in item.items():
            for status, ref in operation["responses"].items():
                if status.isdigit() and int(status) >= 400:
                    response = _resolve(ref, "responses")
                    documented[(method, path, int(status))] = _codes(response["description"])
    all_produced = set().union(*produced.values())
    for key, codes in documented.items():
        assert codes <= all_produced, (key, codes - all_produced)


def test_every_documented_status_of_every_ai_operation_is_exercised(observed: list[Seen]) -> None:
    seen = {(s.method, s.template, s.res.status_code) for s in observed}
    expected = {
        (method, path, int(status))
        for path, item in SPEC["paths"].items()
        if path.startswith(AI_PREFIX)
        for method, operation in item.items()
        for status in operation["responses"]
        if status.isdigit()
    }
    assert expected - seen == set()


def test_provider_failure_is_a_200_with_provider_unavailable_outcome(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    app, images = _configured_app()
    store = app.state.idempotency_store
    with monkeypatch.context() as patch:
        _use_provider(patch, _DownProvider())
        with TestClient(app) as client:
            for name, url in ANALYSIS_ROUTES.items():
                res = client.post(url, json=_body(name, images), headers=_h(key=name))
                assert res.status_code == 200 and "error" not in res.json()
    assert {r.outcome for r in store.rows.values()} == {"provider_unavailable"}
    assert len(store.rows) == len(ANALYSIS_ROUTES)


def test_unknown_ai_route_is_a_documented_404_with_no_store() -> None:
    app, _ = _configured_app()
    with TestClient(app) as client:
        res = client.get(f"{AI_PREFIX}/no-such-route", headers=_h())
    assert res.status_code == 404
    assert res.headers["cache-control"] == "no-store"
    assert _problems(res, "get", "/health", 404) == []


# ----------------------------------------------------------------------------- parameters


def _parameters(operation: dict[str, Any]) -> dict[tuple[str, str], bool]:
    resolved = [_resolve(p, "parameters") for p in operation.get("parameters", [])]
    return {(p["name"], p["in"]): bool(p.get("required", False)) for p in resolved}


def test_parameters_match_generated_schema_except_idempotency_key(app: FastAPI) -> None:
    generated = app.openapi()["paths"]
    for path, item in SPEC["paths"].items():
        for method, operation in item.items():
            documented = _parameters(operation)
            actual = _parameters(generated[path][method])
            key = (IDEMPOTENCY_HEADER, "header")
            if path in ANALYSIS_ROUTES.values():
                # Intentional: documented as required, generated as optional (see module docs).
                assert documented.pop(key) is True, path
                assert actual.pop(key) is False, path
            assert documented == actual, (method, path)


def test_idempotency_key_is_documented_exactly_on_the_analysis_posts() -> None:
    for path, item in SPEC["paths"].items():
        has_key = any(
            (IDEMPOTENCY_HEADER, "header") in _parameters(operation) for operation in item.values()
        )
        assert has_key == (path in ANALYSIS_ROUTES.values()), path
    key = SPEC["components"]["parameters"]["IdempotencyKey"]
    assert key["required"] is True
    assert key["schema"]["maxLength"] == 255  # the orchestrator rejects longer keys


def test_request_body_schemas_match_generated_schema(app: FastAPI) -> None:
    def body_ref(operation: dict[str, Any]) -> str | None:
        content = operation.get("requestBody", {}).get("content", {}).get("application/json")
        return None if content is None else str(content["schema"]["$ref"]).rsplit("/", 1)[1]

    generated = app.openapi()["paths"]
    for path, item in SPEC["paths"].items():
        for method, operation in item.items():
            assert body_ref(operation) == body_ref(generated[path][method]), (method, path)
