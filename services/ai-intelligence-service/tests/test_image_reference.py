"""Unit tests for InMemoryImageReferenceValidator (PL-005 task 4.3, AC-006).

Covers FR-040 to FR-042, FR-090 and FS-008: every invalid reference is rejected with
IMAGE_REFERENCE_INVALID and no byte fetch happens during validation.
"""

from __future__ import annotations

from collections.abc import Callable
from datetime import UTC, datetime, timedelta

import pytest

from app.services.image_reference import (
    IMAGE_REFERENCE_INVALID,
    ImageReferenceClaims,
    ImageReferenceInvalid,
    InMemoryImageReferenceValidator,
)

START = datetime(2026, 1, 1, tzinfo=UTC)


class SpyValidator(InMemoryImageReferenceValidator):
    """Records every fetch_bytes call so tests can prove validate never fetches."""

    def __init__(self, now: Callable[[], datetime] | None = None) -> None:
        super().__init__(now=now)
        self.fetch_calls = 0

    async def fetch_bytes(self, claims: ImageReferenceClaims) -> bytes:
        self.fetch_calls += 1
        return await super().fetch_bytes(claims)


def _make() -> tuple[SpyValidator, list[datetime]]:
    clock = [START]
    return SpyValidator(now=lambda: clock[0]), clock


async def test_valid_reference_validates_and_fetches_simulated_bytes() -> None:
    v, _ = _make()
    raw = v.issue("r1", "org-a", donation_draft_id="draft-9")
    claims = await v.validate(raw, "org-a")
    assert v.fetch_calls == 0
    assert claims.reference_id == "r1"
    assert claims.organization_id == "org-a"
    assert claims.donation_draft_id == "draft-9"
    assert claims.issuer == "donation-service"
    data = await v.fetch_bytes(claims)
    assert data == b"simulated-image-bytes"
    assert v.fetch_calls == 1


@pytest.mark.parametrize("case", ["wrong_org", "malformed", "unknown_issuer", "unregistered_id"])
async def test_claim_mutation_rejected_without_fetch(case: str) -> None:
    v, _ = _make()
    good = v.issue("r1", "org-a")
    raw, org = good, "org-a"
    if case == "wrong_org":
        org = "org-b"
    elif case == "malformed":
        raw = "garbage"
    elif case == "unknown_issuer":
        raw = v.issue("r2", "org-a", issuer="evil")
    else:
        raw = "imgref.v1.donation-service.unknown"
    with pytest.raises(ImageReferenceInvalid) as exc:
        await v.validate(raw, org)
    assert exc.value.code == IMAGE_REFERENCE_INVALID
    assert exc.value.status_code == 422
    assert v.fetch_calls == 0


@pytest.mark.parametrize(
    "raw",
    [
        "",
        "imgref.v1",
        "imgref.v1.donation-service.",
        "imgref.v2.donation-service.r1",
        "other.v1.donation-service.r1",
        "imgref.v1.donation-service.r1.extra",
    ],
)
async def test_malformed_variants_rejected_without_fetch(raw: str) -> None:
    v, _ = _make()
    v.issue("r1", "org-a")
    with pytest.raises(ImageReferenceInvalid) as exc:
        await v.validate(raw, "org-a")
    assert exc.value.code == IMAGE_REFERENCE_INVALID
    assert v.fetch_calls == 0


async def test_expired_reference_rejected_at_and_after_expiry_without_fetch() -> None:
    v, clock = _make()
    raw = v.issue("r1", "org-a", ttl=timedelta(minutes=5))
    clock[0] = START + timedelta(minutes=5)  # expires_at <= now is expired
    with pytest.raises(ImageReferenceInvalid) as exc:
        await v.validate(raw, "org-a")
    assert exc.value.code == IMAGE_REFERENCE_INVALID
    clock[0] = START + timedelta(hours=1)
    with pytest.raises(ImageReferenceInvalid):
        await v.validate(raw, "org-a")
    assert v.fetch_calls == 0


async def test_reference_valid_just_before_expiry() -> None:
    v, clock = _make()
    raw = v.issue("r1", "org-a", ttl=timedelta(minutes=5))
    clock[0] = START + timedelta(minutes=5) - timedelta(seconds=1)
    claims = await v.validate(raw, "org-a")
    assert claims.reference_id == "r1"
    assert v.fetch_calls == 0


async def test_error_message_is_fixed_and_does_not_echo_reference() -> None:
    v, _ = _make()
    raw = v.issue("secret-ref-id", "org-a")
    with pytest.raises(ImageReferenceInvalid) as exc:
        await v.validate(raw, "org-b")
    text = str(exc.value) + getattr(exc.value, "message", "")
    assert "secret-ref-id" not in text
    assert "org-a" not in text
    assert "org-b" not in text
