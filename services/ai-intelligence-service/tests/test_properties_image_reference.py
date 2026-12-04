"""Property test for Image_Reference validation (PL-005 task 4.4).

# Feature: pl-005-ai-intelligence, Property 7: Image_Reference validation is exactly the
# declared rule, and no byte fetch or Provider call happens for an invalid reference

**Validates: Requirements FR-040, FR-041, FR-042, FR-090**
"""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime, timedelta

from hypothesis import given, settings
from hypothesis import strategies as st

from app.services.image_reference import (
    IMAGE_REFERENCE_INVALID,
    ImageReferenceClaims,
    ImageReferenceInvalid,
    ImageReferencePort,
    InMemoryImageReferenceValidator,
)

START = datetime(2026, 1, 1, tzinfo=UTC)

_ids = st.text(alphabet="abcdefghij0123456789-", min_size=1, max_size=12)
_orgs = st.sampled_from(["org-a", "org-b", "org-c"])
_issuers = st.sampled_from(["donation-service", "evil", "other-service"])
_ttls = st.integers(min_value=1, max_value=3600)
_ages = st.integers(min_value=0, max_value=7200)
_shapes = st.sampled_from(["ok", "empty", "garbage", "bad_version", "bad_prefix", "extra", "no_id"])


class SpyValidator(InMemoryImageReferenceValidator):
    def __init__(self, now: datetime) -> None:
        self.current = now
        super().__init__(now=lambda: self.current)
        self.fetch_calls = 0

    async def fetch_bytes(self, claims: ImageReferenceClaims) -> bytes:
        self.fetch_calls += 1
        return await super().fetch_bytes(claims)


class SpyProvider:
    def __init__(self) -> None:
        self.calls = 0
        self.received: list[bytes] = []

    async def analyze(self, image: bytes) -> str:
        self.calls += 1
        self.received.append(image)
        return "suggestion"


async def _image_operation(
    port: ImageReferencePort, provider: SpyProvider, raw: str, org: str
) -> str:
    """The declared sequence: validate, then fetch bytes, then call the Provider."""
    claims = await port.validate(raw, org)
    data = await port.fetch_bytes(claims)
    return await provider.analyze(data)


def _shape(shape: str, valid_raw: str) -> str:
    if shape == "ok":
        return valid_raw
    if shape == "empty":
        return ""
    if shape == "garbage":
        return "garbage"
    if shape == "bad_version":
        return valid_raw.replace("imgref.v1", "imgref.v2", 1)
    if shape == "bad_prefix":
        return valid_raw.replace("imgref.v1", "other.v1", 1)
    if shape == "extra":
        return valid_raw + ".extra"
    return "imgref.v1.donation-service."


@settings(max_examples=100, deadline=None)
@given(
    reference_id=_ids,
    issued_org=_orgs,
    caller_org=_orgs,
    issuer=_issuers,
    ttl=_ttls,
    age=_ages,
    shape=_shapes,
    registered=st.booleans(),
)
def test_validation_is_exactly_the_declared_rule(
    reference_id: str,
    issued_org: str,
    caller_org: str,
    issuer: str,
    ttl: int,
    age: int,
    shape: str,
    registered: bool,
) -> None:
    spy = SpyValidator(START)
    provider = SpyProvider()
    valid_raw = spy.issue(reference_id, issued_org, ttl=timedelta(seconds=ttl), issuer=issuer)
    raw = _shape(shape, valid_raw)
    lookup_raw = raw
    if not registered:
        lookup_raw = raw.replace(reference_id, reference_id + "-x") if shape != "empty" else raw
    spy.current = START + timedelta(seconds=age)

    # Independent oracle for the declared rule.
    expected_valid = (
        shape == "ok"
        and registered
        and issuer == "donation-service"
        and age < ttl
        and issued_org == caller_org
    )

    async def run() -> str | ImageReferenceInvalid:
        try:
            return await _image_operation(spy, provider, lookup_raw, caller_org)
        except ImageReferenceInvalid as exc:
            return exc

    outcome = asyncio.run(run())

    if expected_valid:
        assert outcome == "suggestion"
        assert spy.fetch_calls == 1
        assert provider.calls == 1
    else:
        assert isinstance(outcome, ImageReferenceInvalid)
        assert outcome.code == IMAGE_REFERENCE_INVALID
        assert outcome.status_code == 422
        assert spy.fetch_calls == 0
        assert provider.calls == 0
        assert provider.received == []
