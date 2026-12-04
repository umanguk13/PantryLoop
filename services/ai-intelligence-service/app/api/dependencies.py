"""FastAPI auth dependency for ``/api/v1/ai/**`` (design: Authentication and authorization).

Order: verify the bearer token (SEC-001), then re-validate the Gateway-forwarded membership
claim (SEC-002). The organization comes only from the validated claim, never from a
client-supplied value alone.
"""

from __future__ import annotations

import json
import uuid
from dataclasses import dataclass
from typing import Annotated, Final

from fastapi import Depends, Request

from app.core.auth import MEMBERSHIP_CLAIM_HEADER, AuthVerifierPort, MembershipClaim
from app.core.errors import AppError

ALLOWED_ROLES: Final = frozenset({"DONOR_ADMIN", "DONOR_STAFF"})
ACTIVE_STATUS: Final = "ACTIVE"
_BEARER_PREFIX: Final = "bearer "
_MAX_CLAIM_BYTES: Final = 2048


@dataclass(frozen=True, slots=True)
class CallerContext:
    user_id: str
    organization_id: str
    role: str


def _unauthenticated() -> AppError:
    return AppError("UNAUTHENTICATED", "Authentication is required.", 401)


def _forbidden() -> AppError:
    return AppError("FORBIDDEN", "You are not allowed to do this.", 403)


def _bearer_token(request: Request) -> str:
    header = request.headers.get("authorization", "")
    if header[: len(_BEARER_PREFIX)].lower() != _BEARER_PREFIX:
        raise _unauthenticated()
    token = header[len(_BEARER_PREFIX) :].strip()
    if not token:
        raise _unauthenticated()
    return token


def parse_membership_claim(raw: str | None) -> MembershipClaim:
    """Parse the forwarded claim. Missing or malformed claims fail closed with FORBIDDEN."""
    if raw is None or not raw.strip() or len(raw.encode("utf-8")) > _MAX_CLAIM_BYTES:
        raise _forbidden()
    try:
        data = json.loads(raw)
    except ValueError:
        raise _forbidden() from None
    if not isinstance(data, dict):
        raise _forbidden()
    organization_id = data.get("organizationId")
    role = data.get("role")
    status = data.get("status")
    if not (isinstance(organization_id, str) and isinstance(role, str) and isinstance(status, str)):
        raise _forbidden()
    try:
        uuid.UUID(organization_id)
    except ValueError:
        raise _forbidden() from None
    return MembershipClaim(organization_id=organization_id, role=role, status=status)


def get_caller_context(request: Request) -> CallerContext:
    verifier: AuthVerifierPort = request.app.state.auth_verifier
    claims = verifier.verify(_bearer_token(request))
    if not claims.sub or claims.role != "authenticated":
        raise _unauthenticated()
    membership = parse_membership_claim(request.headers.get(MEMBERSHIP_CLAIM_HEADER))
    if membership.role not in ALLOWED_ROLES or membership.status != ACTIVE_STATUS:
        raise _forbidden()
    return CallerContext(
        user_id=claims.sub, organization_id=membership.organization_id, role=membership.role
    )


CallerDep = Annotated[CallerContext, Depends(get_caller_context)]
