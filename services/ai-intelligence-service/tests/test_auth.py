import pytest

from app.core.auth import AuthClaims, AuthVerifierPort, InMemoryAuthVerifier
from app.core.errors import AppError


def test_verify_returns_configured_claims() -> None:
    verifier: AuthVerifierPort = InMemoryAuthVerifier()
    assert isinstance(verifier, InMemoryAuthVerifier)
    verifier.add_token("t1", "user-1")
    assert verifier.verify("t1") == AuthClaims(sub="user-1", role="authenticated")


@pytest.mark.parametrize("token", ["", "unknown"])
def test_missing_or_unknown_token_is_unauthenticated(token: str) -> None:
    with pytest.raises(AppError) as info:
        InMemoryAuthVerifier().verify(token)
    assert (info.value.code, info.value.status_code) == ("UNAUTHENTICATED", 401)


def test_expired_token_is_token_expired() -> None:
    verifier = InMemoryAuthVerifier()
    verifier.add_token("t1", "user-1")
    verifier.add_expired_token("t1")
    with pytest.raises(AppError) as info:
        verifier.verify("t1")
    assert (info.value.code, info.value.status_code) == ("TOKEN_EXPIRED", 401)


# --- get_caller_context dependency (task 7.3, SEC-001, SEC-002) ---

import json  # noqa: E402

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.api.dependencies import CallerContext, CallerDep  # noqa: E402
from app.core.errors import register_error_handlers  # noqa: E402

ORG = "6f1d2c1e-8a3b-4c55-9e0a-1b2c3d4e5f60"


def _client() -> TestClient:
    app = FastAPI()
    register_error_handlers(app)
    verifier = InMemoryAuthVerifier()
    verifier.add_token("good", "user-1")
    verifier.add_token("service", "user-2", role="service_role")
    verifier.add_expired_token("old")
    app.state.auth_verifier = verifier

    @app.get("/who")
    def who(caller: CallerDep) -> dict[str, str]:
        return {"u": caller.user_id, "o": caller.organization_id, "r": caller.role}

    return TestClient(app)


def _claim(role: str = "DONOR_ADMIN", status: str = "ACTIVE", org: str = ORG) -> str:
    return json.dumps({"organizationId": org, "role": role, "status": status})


def _get(headers: dict[str, str]) -> tuple[int, str]:
    response = _client().get("/who", headers=headers)
    body = response.json()
    return response.status_code, body.get("error", {}).get("code", "")


@pytest.mark.parametrize("role", ["DONOR_ADMIN", "DONOR_STAFF"])
def test_dependency_returns_caller_context(role: str) -> None:
    response = _client().get(
        "/who", headers={"Authorization": "Bearer good", "x-pl-membership": _claim(role)}
    )
    assert response.status_code == 200
    assert response.json() == {"u": "user-1", "o": ORG, "r": role}
    assert CallerContext("user-1", ORG, role).organization_id == ORG


@pytest.mark.parametrize("auth", [None, "Basic abc", "Bearer ", "Bearer unknown", "Bearer service"])
def test_dependency_missing_or_invalid_token(auth: str | None) -> None:
    headers = {"x-pl-membership": _claim()}
    if auth is not None:
        headers["Authorization"] = auth
    assert _get(headers) == (401, "UNAUTHENTICATED")


def test_dependency_expired_token() -> None:
    headers = {"Authorization": "Bearer old", "x-pl-membership": _claim()}
    assert _get(headers) == (401, "TOKEN_EXPIRED")


@pytest.mark.parametrize(
    "claim",
    [
        _claim(role="NGO_ADMIN"),
        _claim(role="PLATFORM_ADMIN"),
        _claim(status="SUSPENDED"),
        None,
        "",
        "not-json",
        "[1]",
        json.dumps({"organizationId": ORG, "role": "DONOR_ADMIN"}),
        json.dumps({"organizationId": 5, "role": "DONOR_ADMIN", "status": "ACTIVE"}),
        _claim(org="not-a-uuid"),
    ],
)
def test_dependency_wrong_role_or_bad_membership(claim: str | None) -> None:
    headers = {"Authorization": "Bearer good"}
    if claim is not None:
        headers["x-pl-membership"] = claim
    assert _get(headers) == (403, "FORBIDDEN")
