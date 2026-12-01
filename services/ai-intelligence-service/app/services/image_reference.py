"""Image reference validation port (PL-005 task 4.1).

A donor image reaches the AI service only as an opaque, Donation-service-issued
reference. `validate` must succeed before `fetch_bytes` is ever called. Only
`reference_id` may be persisted; bytes are never stored.
"""

from __future__ import annotations

from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Final, Literal, Protocol

from pydantic import BaseModel, ConfigDict

from app.core.errors import AppError

IMAGE_REFERENCE_INVALID = "IMAGE_REFERENCE_INVALID"
_IMAGE_REFERENCE_INVALID_MESSAGE = "The image reference is not valid."


class ImageReferenceInvalid(AppError):  # noqa: N818 - name fixed by the PL-005 design
    """Raised for any malformed, forged, expired, unknown-issuer or wrong-organization reference.

    The message is fixed and never says which check failed or echoes the reference.
    """

    def __init__(self) -> None:
        super().__init__(IMAGE_REFERENCE_INVALID, _IMAGE_REFERENCE_INVALID_MESSAGE, 422)


class ImageReferenceClaims(BaseModel):
    """Verified claims of a Donation-service image reference.

    `reference_id` is the only field that may be persisted (FR-043).
    """

    model_config = ConfigDict(extra="forbid", frozen=True)

    reference_id: str
    donation_draft_id: str
    organization_id: str
    issued_at: datetime
    expires_at: datetime
    issuer: Literal["donation-service"]


class ImageReferencePort(Protocol):
    async def validate(
        self, raw_reference: str, caller_organization_id: str
    ) -> ImageReferenceClaims:
        """Verify format, signature, expiry and organization. Raise ImageReferenceInvalid."""
        ...

    async def fetch_bytes(self, claims: ImageReferenceClaims) -> bytes:
        """Return image bytes for validated claims. The caller discards them after use."""
        ...


_REFERENCE_PREFIX: Final = "imgref.v1"
_TRUSTED_ISSUER: Final = "donation-service"
_SIMULATED_IMAGE_BYTES: Final = b"simulated-image-bytes"


class InMemoryImageReferenceValidator:
    """Test double simulating Donation-service-issued image references.

    Raw references look like ``imgref.v1.<issuer>.<reference_id>``. `issue` registers claims
    and returns a reference. Malformed text, an unknown issuer, an unregistered id, an expired
    reference and a wrong organization all raise the same `ImageReferenceInvalid`.
    `validate` never calls `fetch_bytes`; `fetch_bytes` returns fixed simulated bytes.
    """

    def __init__(self, now: Callable[[], datetime] | None = None) -> None:
        self._now: Callable[[], datetime] = now or (lambda: datetime.now(UTC))
        self._issued: dict[str, ImageReferenceClaims] = {}

    def issue(
        self,
        reference_id: str,
        organization_id: str,
        donation_draft_id: str = "draft-1",
        ttl: timedelta = timedelta(minutes=5),
        issuer: str = _TRUSTED_ISSUER,
    ) -> str:
        """Register a reference and return its raw form. A foreign `issuer` simulates a forgery."""
        issued_at = self._now()
        if issuer == _TRUSTED_ISSUER:
            self._issued[reference_id] = ImageReferenceClaims(
                reference_id=reference_id,
                donation_draft_id=donation_draft_id,
                organization_id=organization_id,
                issued_at=issued_at,
                expires_at=issued_at + ttl,
                issuer="donation-service",
            )
        return f"{_REFERENCE_PREFIX}.{issuer}.{reference_id}"

    async def validate(
        self, raw_reference: str, caller_organization_id: str
    ) -> ImageReferenceClaims:
        parts = raw_reference.split(".")
        if len(parts) != 4 or ".".join(parts[:2]) != _REFERENCE_PREFIX or not parts[3]:
            raise ImageReferenceInvalid
        if parts[2] != _TRUSTED_ISSUER:
            raise ImageReferenceInvalid
        claims = self._issued.get(parts[3])
        if claims is None:
            raise ImageReferenceInvalid
        if claims.expires_at <= self._now():
            raise ImageReferenceInvalid
        if claims.organization_id != caller_organization_id:
            raise ImageReferenceInvalid
        return claims

    async def fetch_bytes(self, claims: ImageReferenceClaims) -> bytes:
        return _SIMULATED_IMAGE_BYTES
