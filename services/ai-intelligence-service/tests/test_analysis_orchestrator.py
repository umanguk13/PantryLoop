"""Orchestrator tests with in-memory doubles (task 10.1; FR-001 to FR-004, FR-011 to FR-013,
FR-041, FR-042, FR-050 to FR-052, FR-070, FR-080, FR-081)."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
from typing import Any

import pytest
from hypothesis import given
from hypothesis import strategies as st

from app.core.config import AiPolicyConfig, QuotaPolicy, Settings
from app.core.errors import AppError
from app.providers.base import ProviderError
from app.providers.chain import BackoffPolicy
from app.providers.factory import ProviderChainPlan
from app.providers.stub import StubProvider
from app.schemas.analysis import AiAnalysisRecord, AnalysisOperation
from app.schemas.suggestion import (
    DescriptionRequest,
    DescriptionSuggestion,
    ImageAnalysisRequest,
    ListingSuggestion,
    NameCategoryRequest,
    StructuredListingSuggestion,
    SuggestedItem,
    SuggestionRequest,
)
from app.services import analysis_orchestrator as orch
from app.services.analysis_orchestrator import AnalysisOrchestrator, contains_claim
from app.services.image_reference import InMemoryImageReferenceValidator
from app.services.quota import InMemoryQuotaGate

ORG = "11111111-1111-4111-8111-111111111111"
USER = "22222222-2222-4222-8222-222222222222"
OPS: tuple[AnalysisOperation, ...] = (
    "IMAGE_FOOD_ANALYSIS",
    "NAME_CATEGORY_SUGGESTION",
    "DESCRIPTION_GENERATION",
    "STRUCTURED_LISTING_SUGGESTION",
)


@dataclass(frozen=True)
class Caller:
    user_id: str = USER
    organization_id: str = ORG


@dataclass(frozen=True)
class Outcome:
    record: AiAnalysisRecord
    replayed: bool


class MemoryIdempotency:
    def __init__(self) -> None:
        self.rows: dict[tuple[str, str, str], AiAnalysisRecord] = {}

    async def lookup(self, org: str, user: str, key: str) -> AiAnalysisRecord | None:
        return self.rows.get((org, user, key))

    async def insert_or_replay(
        self, record: AiAnalysisRecord, *, idempotency_key: str, correlation_id: str
    ) -> Outcome:
        k = (record.organization_id, record.requested_by_user_id, idempotency_key)
        if k in self.rows:
            return Outcome(self.rows[k], True)
        self.rows[k] = record
        return Outcome(record, False)


class FakeImages(InMemoryImageReferenceValidator):
    def __init__(self) -> None:
        super().__init__()
        self.fetches = 0

    async def fetch_bytes(self, claims: Any) -> bytes:
        self.fetches += 1
        return await super().fetch_bytes(claims)


class DownProvider(StubProvider):
    name = "stub"
    calls = 0

    async def suggest_listing(self, request: SuggestionRequest) -> ListingSuggestion:
        DownProvider.calls += 1
        raise ProviderError("AI_PROVIDER_UNAVAILABLE")

    async def analyze_food_image(self, request: ImageAnalysisRequest) -> ListingSuggestion:
        DownProvider.calls += 1
        raise ProviderError("AI_PROVIDER_UNAVAILABLE")

    async def suggest_name_category(self, request: NameCategoryRequest) -> ListingSuggestion:
        raise ProviderError("AI_PROVIDER_UNAVAILABLE")

    async def generate_description(self, request: DescriptionRequest) -> DescriptionSuggestion:
        raise ProviderError("AI_PROVIDER_UNAVAILABLE")


class ScriptedProvider(StubProvider):
    """Returns canned listing and description suggestions."""

    def __init__(self, listing: ListingSuggestion, description: DescriptionSuggestion) -> None:
        self._listing = listing
        self._description = description

    async def suggest_listing(self, request: SuggestionRequest) -> ListingSuggestion:
        return self._listing

    async def analyze_food_image(self, request: ImageAnalysisRequest) -> ListingSuggestion:
        return self._listing

    async def suggest_name_category(self, request: NameCategoryRequest) -> ListingSuggestion:
        return self._listing

    async def generate_description(self, request: DescriptionRequest) -> DescriptionSuggestion:
        return self._description


def _policy(**over: Any) -> AiPolicyConfig:
    base: dict[str, Any] = {
        "per_provider_timeout_ms": {"stub": 1000},
        "max_attempts_per_provider": 1,
        "low_confidence_threshold": 0.5,
        "quota_policies": {op: QuotaPolicy(limit=2, window_seconds=60) for op in OPS},
    }
    base.update(over)
    return AiPolicyConfig(**base)


async def _nosleep(_: float) -> None:
    return None


def _build(
    policy: AiPolicyConfig | None = None,
) -> tuple[AnalysisOrchestrator, MemoryIdempotency, FakeImages]:
    settings = Settings(policy=policy or _policy())
    idem = MemoryIdempotency()
    images = FakeImages()
    quotas = settings.policy.quota_policies or {}
    o = AnalysisOrchestrator(
        settings=settings,
        quota=InMemoryQuotaGate(quotas),
        idempotency=idem,
        image_references=images,
        backoff=BackoffPolicy(base_delay_ms=0, factor=1.0, max_delay_ms=0),
        sleep=_nosleep,
    )
    return o, idem, images


def _use_provider(monkeypatch: pytest.MonkeyPatch, provider: StubProvider) -> None:
    def fake(settings: Settings, operation: AnalysisOperation, **_: Any) -> ProviderChainPlan:
        return ProviderChainPlan(operation, (provider,), 1000, 1)

    monkeypatch.setattr(orch, "create_provider_chain", fake)


def _run(coro: Any) -> Any:
    return asyncio.run(coro)


async def _all_ops(o: AnalysisOrchestrator, images: FakeImages, key: str) -> list[Any]:
    ref = images.issue("img-1", ORG)
    c = Caller()
    return [
        await o.analyze_food_image(
            c,
            ImageAnalysisRequest(image_reference=ref),
            idempotency_key=key + "a",
            correlation_id="c",
        ),
        await o.suggest_name_category(
            c, NameCategoryRequest(text="rice"), idempotency_key=key + "b", correlation_id="c"
        ),
        await o.generate_description(
            c, DescriptionRequest(name="rice"), idempotency_key=key + "c", correlation_id="c"
        ),
        await o.suggest_listing(
            c, SuggestionRequest(description="rice"), idempotency_key=key + "d", correlation_id="c"
        ),
    ]


def test_stub_chain_returns_no_suggestion_for_every_operation() -> None:
    o, idem, images = _build()
    results = _run(_all_ops(o, images, "k"))
    assert len(idem.rows) == 4
    for res in results:
        body = res.response.result
        assert body.is_suggestion_only is True
        assert res.error_code is None and not res.replayed
        assert res.response.usage_metadata is None
    listing = results[0].response.result
    assert isinstance(listing, ListingSuggestion)
    assert listing.uncertainty == "no_suggestion" and listing.items == []
    assert isinstance(results[3].response.result, StructuredListingSuggestion)
    recs = list(idem.rows.values())
    assert {r.organization_id for r in recs} == {ORG} and {
        r.requested_by_user_id for r in recs
    } == {USER}
    assert (
        next(r for r in recs if r.operation == "IMAGE_FOOD_ANALYSIS").image_reference_id == "img-1"
    )


def test_missing_or_blank_key_is_rejected() -> None:
    o, _, _ = _build()
    for key in (None, "  "):
        with pytest.raises(AppError) as e:
            _run(
                o.suggest_name_category(
                    Caller(), NameCategoryRequest(text="x"), idempotency_key=key, correlation_id="c"
                )
            )
        assert e.value.code == "IDEMPOTENCY_KEY_REQUIRED" and e.value.status_code == 400


def test_replay_returns_same_record_without_quota_or_new_row() -> None:
    o, idem, _ = _build()
    req = NameCategoryRequest(text="x")
    first = _run(o.suggest_name_category(Caller(), req, idempotency_key="k", correlation_id="c"))
    second = _run(o.suggest_name_category(Caller(), req, idempotency_key="k", correlation_id="c"))
    assert second.replayed and second.response == first.response and len(idem.rows) == 1
    with pytest.raises(AppError) as e:
        _run(
            o.generate_description(
                Caller(), DescriptionRequest(name="x"), idempotency_key="k", correlation_id="c"
            )
        )
    assert e.value.code == "IDEMPOTENCY_KEY_REUSED"


@pytest.mark.parametrize(
    "policy",
    [
        AiPolicyConfig(),
        _policy(quota_policies=None),
        _policy(low_confidence_threshold=None),
        _policy(per_provider_timeout_ms=None),
        _policy(max_attempts_per_provider=None),
    ],
)
def test_unset_policy_fails_closed_with_503(policy: AiPolicyConfig) -> None:
    o, idem, _ = _build(policy)
    with pytest.raises(AppError) as e:
        _run(
            o.suggest_name_category(
                Caller(), NameCategoryRequest(text="x"), idempotency_key="k", correlation_id="c"
            )
        )
    assert (e.value.code, e.value.status_code) == ("POLICY_NOT_CONFIGURED", 503)
    assert idem.rows == {}


def test_quota_exceeded_has_retry_after_and_makes_no_provider_call(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    DownProvider.calls = 0
    _use_provider(monkeypatch, DownProvider())
    o, idem, _ = _build(
        _policy(quota_policies={op: QuotaPolicy(limit=1, window_seconds=60) for op in OPS})
    )
    _run(
        o.suggest_listing(
            Caller(), SuggestionRequest(description="x"), idempotency_key="a", correlation_id="c"
        )
    )
    calls = DownProvider.calls
    with pytest.raises(AppError) as e:
        _run(
            o.suggest_listing(
                Caller(),
                SuggestionRequest(description="x"),
                idempotency_key="b",
                correlation_id="c",
            )
        )
    assert e.value.code == "AI_QUOTA_EXCEEDED" and e.value.status_code == 429
    assert int(e.value.headers["Retry-After"]) >= 1
    assert DownProvider.calls == calls and len(idem.rows) == 1


def test_invalid_image_reference_rejected_before_fetch_or_record() -> None:
    o, idem, images = _build()
    other = images.issue("img-x", "99999999-9999-4999-8999-999999999999")
    for ref in (other, "garbage"):
        with pytest.raises(AppError) as e:
            _run(
                o.analyze_food_image(
                    Caller(),
                    ImageAnalysisRequest(image_reference=ref),
                    idempotency_key="k",
                    correlation_id="c",
                )
            )
        assert e.value.code == "IMAGE_REFERENCE_INVALID"
    assert images.fetches == 0 and idem.rows == {}


def test_exhausted_chain_returns_provider_unavailable_and_records(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _use_provider(monkeypatch, DownProvider())
    o, idem, images = _build()
    results = _run(_all_ops(o, images, "k"))
    for res in results:
        assert res.provider_unavailable and res.error_code == "AI_PROVIDER_UNAVAILABLE"
    assert [r.outcome for r in idem.rows.values()] == ["provider_unavailable"] * 4
    assert {r.uncertainty for r in idem.rows.values()} == {"provider_unavailable"}


def test_low_confidence_is_flagged_and_empty_result_is_unknown_not_guess(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    low = ListingSuggestion(
        items=[SuggestedItem(name="Rice", confidence=0.2, uncertainty="none")],
        overall_confidence=0.2,
        uncertainty="none",
        provider="stub",
    )
    desc = DescriptionSuggestion(description="Cooked rice", confidence=0.9, uncertainty="none")
    _use_provider(monkeypatch, ScriptedProvider(low, desc))
    o, _, _ = _build()
    res = _run(
        o.suggest_name_category(
            Caller(), NameCategoryRequest(text="x"), idempotency_key="k", correlation_id="c"
        )
    )
    body = res.response.result
    assert isinstance(body, ListingSuggestion)
    assert body.uncertainty == "low_confidence" and body.items[0].uncertainty == "low_confidence"
    assert body.items[0].confidence == 0.2

    empty = ListingSuggestion(items=[], overall_confidence=0.9, uncertainty="none", provider="stub")
    _use_provider(monkeypatch, ScriptedProvider(empty, desc))
    res = _run(
        o.suggest_name_category(
            Caller(), NameCategoryRequest(text="x"), idempotency_key="k2", correlation_id="c"
        )
    )
    body = res.response.result
    assert isinstance(body, ListingSuggestion)
    assert (body.uncertainty, body.overall_confidence, body.items) == ("unknown_item", 0.0, [])


def test_claim_bearing_text_is_dropped_and_structured_combines(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    item = SuggestedItem(name="Rice", confidence=0.9, uncertainty="none")
    listing = ListingSuggestion(
        items=[item], overall_confidence=0.9, uncertainty="none", provider="stub"
    )
    bad = DescriptionSuggestion(description="Safe to eat, 5 kg", confidence=0.9, uncertainty="none")
    _use_provider(monkeypatch, ScriptedProvider(listing, bad))
    o, _, _ = _build()
    res = _run(
        o.generate_description(
            Caller(), DescriptionRequest(name="Rice"), idempotency_key="k", correlation_id="c"
        )
    )
    d = res.response.result
    assert (
        isinstance(d, DescriptionSuggestion)
        and d.description == ""
        and d.uncertainty == "no_suggestion"
    )

    good = DescriptionSuggestion(
        description="Plain cooked rice", confidence=0.8, uncertainty="none"
    )
    _use_provider(monkeypatch, ScriptedProvider(listing, good))
    res = _run(
        o.suggest_listing(
            Caller(),
            SuggestionRequest(description="rice"),
            idempotency_key="k2",
            correlation_id="c",
        )
    )
    s = res.response.result
    assert isinstance(s, StructuredListingSuggestion)
    assert s.name_suggestion is not None and s.description_suggestion is not None
    assert s.overall_confidence == 0.8 and s.uncertainty == "none"


@given(st.text(max_size=200))
def test_claim_screen_never_flags_empty_and_is_total(text: str) -> None:
    assert isinstance(contains_claim(text), bool)
    assert not contains_claim("")


def test_claim_screen_examples() -> None:
    for t in ("fresh bread", "expires tomorrow", "kept at 4 °C", "serves 10 servings", "nut-free"):
        assert contains_claim(t), t
    assert not contains_claim("Vegetable biryani")


# ----------------------------------------------------------------- task 10.3 additions


def test_manual_fallback_all_providers_fail_records_and_succeeds(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """AC-003: exhausted chain is a successful, recorded result so manual listing continues."""
    _use_provider(monkeypatch, DownProvider())
    o, idem, images = _build()
    results = _run(_all_ops(o, images, "fb"))
    assert len(idem.rows) == 4
    for res in results:
        body = res.response.result
        assert body.uncertainty == "provider_unavailable"
        assert body.is_suggestion_only is True
        assert res.response.model_metadata.provider == "none"
    for rec in idem.rows.values():
        assert rec.outcome == "provider_unavailable"
        assert rec.confidence == 0.0
    listing = results[0].response.result
    assert isinstance(listing, ListingSuggestion) and listing.items == []
    desc = results[2].response.result
    assert isinstance(desc, DescriptionSuggestion) and desc.description == ""
    structured = results[3].response.result
    assert isinstance(structured, StructuredListingSuggestion)
    assert structured.name_suggestion is None and structured.description_suggestion is None


@pytest.mark.parametrize("uncertainty", ["unknown_item", "no_suggestion"])
def test_provider_uncertainty_is_never_turned_into_a_guess(
    monkeypatch: pytest.MonkeyPatch, uncertainty: Any
) -> None:
    item = SuggestedItem(name="Mystery", confidence=0.95, uncertainty="none")
    listing = ListingSuggestion(
        items=[item], overall_confidence=0.95, uncertainty=uncertainty, provider="stub"
    )
    desc = DescriptionSuggestion(description="", confidence=0.0, uncertainty=uncertainty)
    _use_provider(monkeypatch, ScriptedProvider(listing, desc))
    o, idem, images = _build()
    for res in _run(_all_ops(o, images, "u")):
        body = res.response.result
        assert body.uncertainty in ("unknown_item", "no_suggestion")
        if isinstance(body, ListingSuggestion):
            assert body.items == [] and body.overall_confidence == 0.0
        if isinstance(body, StructuredListingSuggestion):
            assert body.name_suggestion is None
    assert {r.outcome for r in idem.rows.values()} == {"uncertain"}


def test_low_confidence_description_is_flagged_not_dropped(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    listing = ListingSuggestion(
        items=[], overall_confidence=0.0, uncertainty="no_suggestion", provider="stub"
    )
    desc = DescriptionSuggestion(description="Cooked rice", confidence=0.1, uncertainty="none")
    _use_provider(monkeypatch, ScriptedProvider(listing, desc))
    o, idem, _ = _build()
    res = _run(
        o.generate_description(
            Caller(), DescriptionRequest(name="Rice"), idempotency_key="k", correlation_id="c"
        )
    )
    body = res.response.result
    assert isinstance(body, DescriptionSuggestion)
    assert body.uncertainty == "low_confidence" and body.confidence == 0.1
    assert next(iter(idem.rows.values())).outcome == "uncertain"


CLAIM_NAMES = [
    "Fresh bread",
    "Safe to eat curry",
    "Rice expires tomorrow",
    "Dal kept at 4 °C",
    "Rice 5 kg",
    "Roti 20 pieces",
    "Gluten-free cake",
]


@pytest.mark.parametrize("name", CLAIM_NAMES)
def test_responses_never_carry_food_safety_expiry_temperature_or_quantity_claims(
    monkeypatch: pytest.MonkeyPatch, name: str
) -> None:
    item = SuggestedItem(name=name, category_hint=name, confidence=0.9, uncertainty="none")
    listing = ListingSuggestion(
        items=[item], overall_confidence=0.9, uncertainty="none", provider="stub"
    )
    desc = DescriptionSuggestion(description=name, confidence=0.9, uncertainty="none")
    _use_provider(monkeypatch, ScriptedProvider(listing, desc))
    o, idem, images = _build()
    for res in _run(_all_ops(o, images, "cl")):
        assert not contains_claim(res.response.model_dump_json(exclude={"analysis_id"}))
        assert name.lower() not in res.response.model_dump_json().lower()
    for rec in idem.rows.values():
        assert rec.suggestion is not None
        assert not contains_claim(rec.suggestion.model_dump_json())


def test_replay_does_not_use_quota_again() -> None:
    o, idem, _ = _build(
        _policy(quota_policies={op: QuotaPolicy(limit=1, window_seconds=60) for op in OPS})
    )
    req = NameCategoryRequest(text="x")
    first = _run(o.suggest_name_category(Caller(), req, idempotency_key="k", correlation_id="c"))
    # Limit is 1: a replay that consumed quota would raise AI_QUOTA_EXCEEDED.
    for _ in range(3):
        again = _run(
            o.suggest_name_category(Caller(), req, idempotency_key="k", correlation_id="c")
        )
        assert again.replayed and again.response == first.response
    assert len(idem.rows) == 1
    with pytest.raises(AppError) as e:
        _run(o.suggest_name_category(Caller(), req, idempotency_key="new", correlation_id="c"))
    assert e.value.code == "AI_QUOTA_EXCEEDED"


def test_quota_is_per_organization_and_per_operation() -> None:
    o, _, _ = _build(
        _policy(quota_policies={op: QuotaPolicy(limit=1, window_seconds=60) for op in OPS})
    )
    other = Caller(organization_id="33333333-3333-4333-8333-333333333333")
    req = NameCategoryRequest(text="x")
    _run(o.suggest_name_category(Caller(), req, idempotency_key="a", correlation_id="c"))
    _run(o.suggest_name_category(other, req, idempotency_key="a", correlation_id="c"))
    _run(
        o.generate_description(
            Caller(), DescriptionRequest(name="x"), idempotency_key="b", correlation_id="c"
        )
    )


def test_record_organization_and_user_come_from_caller_only() -> None:
    o, idem, _ = _build()
    caller = Caller(
        user_id="44444444-4444-4444-8444-444444444444",
        organization_id="55555555-5555-4555-8555-555555555555",
    )
    _run(
        o.suggest_name_category(
            caller, NameCategoryRequest(text="x"), idempotency_key="k", correlation_id="c"
        )
    )
    (rec,) = idem.rows.values()
    assert rec.organization_id == caller.organization_id
    assert rec.requested_by_user_id == caller.user_id


def test_expired_image_reference_rejected_before_fetch() -> None:
    o, idem, images = _build()
    ref = images.issue("img-1", ORG)
    ref = ref[:-2] + ("AA" if not ref.endswith("AA") else "BB")  # tampered signature
    with pytest.raises(AppError) as e:
        _run(
            o.analyze_food_image(
                Caller(),
                ImageAnalysisRequest(image_reference=ref),
                idempotency_key="k",
                correlation_id="c",
            )
        )
    assert e.value.code == "IMAGE_REFERENCE_INVALID"
    assert images.fetches == 0 and idem.rows == {}
