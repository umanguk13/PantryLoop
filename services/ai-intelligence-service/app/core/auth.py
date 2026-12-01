"""Authentication ports and a test double.

The port, an in-memory fake and the real ``JwksAuthVerifier`` (PyJWT with ``PyJWKClient``,
approved under OD-08) live here. The factory returns the in-memory fake unless the JWKS URL,
issuer and audience are all configured.

Gateway-forwarded trusted membership claim (PROPOSAL per OD-06, NOT finalized)
------------------------------------------------------------------------------
The AI service does not own membership data (DO-004). After verifying the user token itself
(SEC-001), it expects the Gateway to forward the caller's membership for the organization named
in the request, following the PL-002 trusted-header pattern. The service must re-validate that
the claim is present and well formed before using it (SEC-002) and must never take the
organization from a client-supplied value alone.

Proposed header: ``x-pl-membership`` (``MEMBERSHIP_CLAIM_HEADER``), a JSON object::

    {"organizationId": "<uuid>", "role": "DONOR_ADMIN" | "DONOR_STAFF", "status": "ACTIVE"}

Header name, structure and signing/integrity mechanism are open (OD-06, OD-08) and may change.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Final, Protocol

import jwt
from jwt import PyJWKClient

from app.core.config import Settings
from app.core.errors import AppError

MEMBERSHIP_CLAIM_HEADER: Final = "x-pl-membership"  # proposal only, see module docstring


@dataclass(frozen=True, slots=True)
class AuthClaims:
    """Verified user-token claims. ``role`` is the token role (for example ``authenticated``)."""

    sub: str
    role: str


@dataclass(frozen=True, slots=True)
class MembershipClaim:
    """Proposed shape of the Gateway-forwarded membership claim (not finalized, OD-06)."""

    organization_id: str
    role: str  # DONOR_ADMIN or DONOR_STAFF
    status: str  # ACTIVE is the only value that authorizes


class AuthVerifierPort(Protocol):
    """Verifies a bearer token and returns its claims.

    Raises ``AppError`` ``UNAUTHENTICATED`` (401) for a missing, malformed or invalid token and
    ``TOKEN_EXPIRED`` (401) for an expired one (FS-001, FS-002).
    """

    def verify(self, token: str) -> AuthClaims: ...


def _unauthenticated() -> AppError:
    return AppError("UNAUTHENTICATED", "Authentication is required.", 401)


def _token_expired() -> AppError:
    return AppError("TOKEN_EXPIRED", "The token has expired.", 401)


class InMemoryAuthVerifier:
    """Configurable fake for tests and local development. Not a security control."""

    def __init__(self) -> None:
        self._valid: dict[str, AuthClaims] = {}
        self._expired: set[str] = set()

    def add_token(self, token: str, sub: str, role: str = "authenticated") -> None:
        self._expired.discard(token)
        self._valid[token] = AuthClaims(sub=sub, role=role)

    def add_expired_token(self, token: str) -> None:
        self._valid.pop(token, None)
        self._expired.add(token)

    def verify(self, token: str) -> AuthClaims:
        if not token:
            raise _unauthenticated()
        if token in self._expired:
            raise _token_expired()
        claims = self._valid.get(token)
        if claims is None:
            raise _unauthenticated()
        return claims


# Asymmetric algorithms only. "none" and HMAC are never accepted.
ALLOWED_ALGORITHMS: Final = ("RS256", "ES256")
JWKS_CACHE_SECONDS: Final = 300
JWKS_FETCH_TIMEOUT_SECONDS: Final = 5
CLOCK_SKEW_SECONDS: Final = 30


class JwksAuthVerifier:
    """Verifies Supabase user tokens against a JWKS (SEC-001, OD-08).

    Checks signature, issuer, audience, expiry, non-empty ``sub`` and ``role == "authenticated"``.
    Expiry maps to ``TOKEN_EXPIRED``; every other failure (including JWKS fetch errors) maps to
    ``UNAUTHENTICATED``. Errors and logs never carry token or claim content.
    """

    def __init__(
        self,
        jwks_url: str,
        issuer: str,
        audience: str,
        *,
        jwk_client: PyJWKClient | None = None,
    ) -> None:
        self._issuer = issuer
        self._audience = audience
        self._client = jwk_client or PyJWKClient(
            jwks_url,
            cache_keys=True,
            cache_jwk_set=True,
            lifespan=JWKS_CACHE_SECONDS,
            timeout=JWKS_FETCH_TIMEOUT_SECONDS,
        )

    def verify(self, token: str) -> AuthClaims:
        if not token:
            raise _unauthenticated()
        try:
            key = self._client.get_signing_key_from_jwt(token).key
            payload: dict[str, Any] = jwt.decode(
                token,
                key,
                algorithms=list(ALLOWED_ALGORITHMS),
                audience=self._audience,
                issuer=self._issuer,
                leeway=CLOCK_SKEW_SECONDS,
                options={"require": ["exp", "sub", "iss", "aud"]},
            )
        except jwt.ExpiredSignatureError:
            raise _token_expired() from None
        except Exception:  # every other failure is the same safe 401
            raise _unauthenticated() from None
        sub = payload.get("sub")
        role = payload.get("role")
        if not isinstance(sub, str) or not sub or role != "authenticated":
            raise _unauthenticated()
        return AuthClaims(sub=sub, role=role)


def create_auth_verifier(settings: Settings) -> AuthVerifierPort:
    """Real verifier only when JWKS URL, issuer and audience are all set, else the fake."""
    if settings.auth_jwks_url and settings.auth_issuer and settings.auth_audience:
        return JwksAuthVerifier(
            settings.auth_jwks_url, settings.auth_issuer, settings.auth_audience
        )
    return InMemoryAuthVerifier()
