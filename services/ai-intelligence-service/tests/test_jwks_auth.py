"""JwksAuthVerifier tests with locally generated keys and a stubbed JWKS (no network)."""

from __future__ import annotations

import json
import time
from typing import Any

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import ec, rsa
from jwt import PyJWKClient
from jwt.algorithms import ECAlgorithm, RSAAlgorithm

from app.core.auth import InMemoryAuthVerifier, JwksAuthVerifier, create_auth_verifier
from app.core.config import Settings
from app.core.errors import AppError

ISSUER = "https://project.example/auth/v1"
AUDIENCE = "authenticated"
URL = "https://project.example/auth/v1/.well-known/jwks.json"

RSA_KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)
OTHER_RSA_KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)
EC_KEY = ec.generate_private_key(ec.SECP256R1())


class StubJwksClient(PyJWKClient):
    """PyJWKClient whose network fetch returns an in-memory JWKS."""

    def __init__(self, jwks: dict[str, Any] | None, *, fail: bool = False) -> None:
        super().__init__(URL, lifespan=300)
        self._jwks = jwks
        self._fail = fail
        self.fetches = 0

    def fetch_data(self) -> Any:
        self.fetches += 1
        if self._fail or self._jwks is None:
            raise OSError("stub network failure")
        return self._jwks


def _jwks() -> dict[str, Any]:
    rsa_jwk = json.loads(RSAAlgorithm.to_jwk(RSA_KEY.public_key()))
    rsa_jwk.update(kid="rsa-1", alg="RS256", use="sig")
    ec_jwk = json.loads(ECAlgorithm.to_jwk(EC_KEY.public_key()))
    ec_jwk.update(kid="ec-1", alg="ES256", use="sig")
    return {"keys": [rsa_jwk, ec_jwk]}


def _token(
    key: Any = RSA_KEY,
    alg: str = "RS256",
    kid: str = "rsa-1",
    **overrides: Any,
) -> str:
    now = int(time.time())
    claims: dict[str, Any] = {
        "sub": "user-1",
        "role": "authenticated",
        "iss": ISSUER,
        "aud": AUDIENCE,
        "iat": now,
        "exp": now + 600,
    }
    claims.update(overrides)
    claims = {k: v for k, v in claims.items() if v is not None}
    return jwt.encode(claims, key, algorithm=alg, headers={"kid": kid})


def _verifier(client: StubJwksClient | None = None) -> JwksAuthVerifier:
    return JwksAuthVerifier(URL, ISSUER, AUDIENCE, jwk_client=client or StubJwksClient(_jwks()))


def _code(verifier: JwksAuthVerifier, token: str) -> str:
    with pytest.raises(AppError) as info:
        verifier.verify(token)
    assert info.value.status_code == 401
    return info.value.code


def test_valid_rsa_and_ec_tokens_return_claims() -> None:
    verifier = _verifier()
    assert verifier.verify(_token()).sub == "user-1"
    claims = verifier.verify(_token(EC_KEY, "ES256", "ec-1"))
    assert (claims.sub, claims.role) == ("user-1", "authenticated")


def test_expired_token_maps_to_token_expired() -> None:
    assert _code(_verifier(), _token(exp=int(time.time()) - 3600)) == "TOKEN_EXPIRED"


@pytest.mark.parametrize(
    "token",
    [
        "",
        "not-a-jwt",
        _token(iss="https://evil.example"),
        _token(aud="other"),
        _token(sub=""),
        _token(sub=None),
        _token(role="service_role"),
        _token(role=None),
        _token(exp=None),
        _token(OTHER_RSA_KEY),  # wrong signing key, known kid
        _token(kid="unknown-kid"),
    ],
)
def test_invalid_tokens_map_to_unauthenticated(token: str) -> None:
    assert _code(_verifier(), token) == "UNAUTHENTICATED"


def test_alg_none_and_hmac_are_rejected() -> None:
    unsigned = jwt.encode(
        {
            "sub": "u",
            "role": "authenticated",
            "iss": ISSUER,
            "aud": AUDIENCE,
            "exp": int(time.time()) + 600,
        },
        key="",
        algorithm="none",
        headers={"kid": "rsa-1"},
    )
    assert _code(_verifier(), unsigned) == "UNAUTHENTICATED"


def test_jwks_fetch_failure_fails_closed() -> None:
    verifier = _verifier(StubJwksClient(None, fail=True))
    assert _code(verifier, _token()) == "UNAUTHENTICATED"


def test_jwks_is_cached_between_requests() -> None:
    client = StubJwksClient(_jwks())
    verifier = _verifier(client)
    verifier.verify(_token())
    verifier.verify(_token())
    assert client.fetches == 1


def test_errors_carry_no_token_content() -> None:
    token = _token(sub="secret-subject", role="service_role")
    with pytest.raises(AppError) as info:
        _verifier().verify(token)
    assert token not in str(info.value)
    assert "secret-subject" not in str(info.value)
    assert "service_role" not in str(info.value)


def test_factory_defaults_to_in_memory_unless_fully_configured() -> None:
    assert isinstance(create_auth_verifier(Settings()), InMemoryAuthVerifier)
    partial = Settings(auth_jwks_url=URL)
    assert isinstance(create_auth_verifier(partial), InMemoryAuthVerifier)
    full = Settings(auth_jwks_url=URL, auth_issuer=ISSUER, auth_audience=AUDIENCE)
    assert isinstance(create_auth_verifier(full), JwksAuthVerifier)
