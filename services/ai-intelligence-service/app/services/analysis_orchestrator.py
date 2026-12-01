"""Analysis orchestrator (PL-005 task 10.1).

One use case per Analysis_Operation. Flow for every operation:

1. Require an Idempotency-Key (FS-006) and replay a stored result before any other work.
2. Resolve policy. An unset provider timeout, attempt limit, quota or confidence threshold
   fails closed with POLICY_NOT_CONFIGURED (FR-052).
3. Quota gate (FR-050, FR-051). No Provider call on rejection.
4. Image operations only: validate the Image_Reference before any byte fetch (FR-041, FR-042).
5. Build the call plan through the injection guard (FR-060, FR-063).
6. Run the provider chain. Fetched bytes are discarded right after the call (FR-043).
7. Shape the result. Low confidence or an unidentified item becomes uncertainty, never a
   guess (FR-011, FR-012). Text carrying a safety, freshness, expiry, temperature or quantity
   claim is dropped (FR-003, FR-006).
8. Exhausted chain: return a stable provider_unavailable result so manual listing continues
   (FR-013, FR-080, FR-081).
9. Write exactly one AiAnalysisRecord with organization and user taken from the authenticated
   caller only (FR-070).

No FastAPI or SQL imports. Collaborators are ports so tests use in-memory doubles.

Known limitation: `AiProvider` methods take their request model and not the
`ProviderCallPlan`, so the plan (and fetched image bytes) is built and size-checked here but
is not yet handed to a real Provider. Real providers arrive with OD-01.
"""

from __future__ import annotations

import asyncio
import logging
import re
import time
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Final, Literal, Protocol

from app.core.config import QuotaPolicy, Settings
from app.core.errors import (
    AppError,
    ai_quota_exceeded,
    idempotency_key_required,
    idempotency_key_reused,
    policy_not_configured,
)
from app.providers.base import AiProvider
from app.providers.chain import (
    BackoffPolicy,
    ChainExhausted,
    ChainResult,
    Suggestion,
    run_chain,
)
from app.providers.factory import ProviderChainPlan, create_provider_chain
from app.schemas.analysis import (
    AiAnalysisRecord,
    AnalysisOperation,
    AnalysisResponse,
    ModelMetadata,
)
from app.schemas.suggestion import (
    DescriptionRequest,
    DescriptionSuggestion,
    ImageAnalysisRequest,
    ListingSuggestion,
    NameCategoryRequest,
    StructuredListingSuggestion,
    SuggestedItem,
    SuggestionRequest,
    Uncertainty,
)
from app.services.image_reference import ImageReferencePort
from app.services.injection_guard import DonorContent, build_call_plan
from app.services.quota import QuotaPort

Shaped = ListingSuggestion | DescriptionSuggestion | StructuredListingSuggestion

_MAX_IDEMPOTENCY_KEY_LENGTH: Final = 255
_UNAVAILABLE_PROVIDER: Final = "none"
_UNSPECIFIED: Final = "unspecified"

# Conservative screen for claims a suggestion must never carry (FR-003, FR-006). A match drops
# the text rather than rewriting it.
_CLAIM_PATTERN: Final = re.compile(
    r"safe to (?:eat|consume)|food[- ]safe|\bfresh\w*|\bexpir\w*|best before|use by|shelf[- ]life"
    r"|\b(?:allergen|gluten|nut|dairy)[- ]free\b|contaminat\w*|\brefrigerat\w*|\bfrozen\b"
    r"|\bchilled\b|\d\s*°"
    r"|\b\d+(?:\.\d+)?\s*(?:kg|g|grams?|litres?|liters?|ml|servings?|portions?|plates?"
    r"|pieces?|units?|meals?)\b",
    re.IGNORECASE,
)


class Caller(Protocol):
    """Authenticated caller. `api.dependencies.CallerContext` satisfies this structurally."""

    @property
    def user_id(self) -> str: ...

    @property
    def organization_id(self) -> str: ...


class RecordOutcomeLike(Protocol):
    @property
    def record(self) -> AiAnalysisRecord: ...

    @property
    def replayed(self) -> bool: ...


class IdempotencyPort(Protocol):
    """Satisfied by `infrastructure.idempotency.IdempotencyStore`."""

    async def lookup(
        self, organization_id: str, user_id: str, idempotency_key: str
    ) -> AiAnalysisRecord | None: ...

    async def insert_or_replay(
        self, record: AiAnalysisRecord, *, idempotency_key: str, correlation_id: str
    ) -> RecordOutcomeLike: ...


@dataclass(frozen=True)
class AnalysisResult:
    """Orchestrator output. The route (task 10.2) maps it to an HTTP response."""

    response: AnalysisResponse
    replayed: bool
    provider_unavailable: bool

    @property
    def error_code(self) -> Literal["AI_PROVIDER_UNAVAILABLE"] | None:
        """Stable code the client can use to fall back to manual entry. Not an HTTP error."""
        return "AI_PROVIDER_UNAVAILABLE" if self.provider_unavailable else None


@dataclass(frozen=True)
class _Policy:
    chain: ProviderChainPlan
    quota: QuotaPolicy
    threshold: float


def contains_claim(text: str) -> bool:
    return _CLAIM_PATTERN.search(text) is not None


def _flag_low_confidence(
    uncertainty: Uncertainty, confidence: float, threshold: float
) -> Uncertainty:
    if uncertainty == "none" and confidence < threshold:
        return "low_confidence"
    return uncertainty


def shape_listing(
    suggestion: ListingSuggestion, *, threshold: float, max_items: int | None
) -> ListingSuggestion:
    """Apply FR-011 to FR-013 and drop claim-bearing items. Never invents an item."""
    items = [
        i
        for i in suggestion.items
        if not contains_claim(i.name) and not contains_claim(i.category_hint or "")
    ]
    if max_items is not None:
        items = items[:max_items]
    uncertainty = suggestion.uncertainty
    if uncertainty in ("no_suggestion", "provider_unavailable"):
        return ListingSuggestion(
            items=[],
            overall_confidence=0.0,
            uncertainty="no_suggestion",
            provider=suggestion.provider,
        )
    if uncertainty == "unknown_item" or not items:
        return ListingSuggestion(
            items=[],
            overall_confidence=0.0,
            uncertainty="unknown_item",
            provider=suggestion.provider,
        )
    shaped_items = [
        SuggestedItem(
            name=i.name,
            category_hint=i.category_hint,
            confidence=i.confidence,
            uncertainty=_flag_low_confidence(i.uncertainty, i.confidence, threshold),
        )
        for i in items
    ]
    return ListingSuggestion(
        items=shaped_items,
        overall_confidence=suggestion.overall_confidence,
        uncertainty=_flag_low_confidence(uncertainty, suggestion.overall_confidence, threshold),
        provider=suggestion.provider,
    )


def shape_description(
    suggestion: DescriptionSuggestion, *, threshold: float
) -> DescriptionSuggestion:
    uncertainty = suggestion.uncertainty
    if uncertainty == "unknown_item":
        return DescriptionSuggestion(description="", confidence=0.0, uncertainty="unknown_item")
    if (
        uncertainty in ("no_suggestion", "provider_unavailable")
        or not suggestion.description.strip()
        or contains_claim(suggestion.description)
    ):
        return DescriptionSuggestion(description="", confidence=0.0, uncertainty="no_suggestion")
    return DescriptionSuggestion(
        description=suggestion.description,
        confidence=suggestion.confidence,
        uncertainty=_flag_low_confidence(uncertainty, suggestion.confidence, threshold),
    )


def _summary(shaped: Shaped) -> tuple[float, Uncertainty]:
    if isinstance(shaped, DescriptionSuggestion):
        return shaped.confidence, shaped.uncertainty
    return shaped.overall_confidence, shaped.uncertainty


class AnalysisOrchestrator:
    def __init__(
        self,
        *,
        settings: Settings,
        quota: QuotaPort,
        idempotency: IdempotencyPort,
        image_references: ImageReferencePort,
        backoff: BackoffPolicy,
        clock: Callable[[], datetime] | None = None,
        id_factory: Callable[[], str] | None = None,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
        logger: logging.Logger | None = None,
    ) -> None:
        self._logger = logger
        self._settings = settings
        self._quota = quota
        self._idempotency = idempotency
        self._images = image_references
        self._backoff = backoff
        self._clock: Callable[[], datetime] = clock or (lambda: datetime.now(UTC))
        self._new_id: Callable[[], str] = id_factory or (lambda: str(uuid.uuid4()))
        self._sleep = sleep

    # ----------------------------------------------------------------- operations

    async def analyze_food_image(
        self,
        caller: Caller,
        request: ImageAnalysisRequest,
        *,
        idempotency_key: str | None,
        correlation_id: str,
    ) -> AnalysisResult:
        def make_call(image_id: str | None) -> Callable[[AiProvider], Awaitable[Suggestion]]:
            body = ImageAnalysisRequest(image_reference=image_id or "")

            async def call(provider: AiProvider) -> Suggestion:
                return await provider.analyze_food_image(body)

            return call

        return await self._run(
            caller,
            "IMAGE_FOOD_ANALYSIS",
            idempotency_key,
            correlation_id,
            raw_image_reference=request.image_reference,
            texts=(),
            make_call=make_call,
            shape=lambda s, t: shape_listing(_as_listing(s), threshold=t, max_items=None),
            unavailable=_unavailable_listing,
        )

    async def suggest_name_category(
        self,
        caller: Caller,
        request: NameCategoryRequest,
        *,
        idempotency_key: str | None,
        correlation_id: str,
    ) -> AnalysisResult:
        def make_call(_: str | None) -> Callable[[AiProvider], Awaitable[Suggestion]]:
            async def call(provider: AiProvider) -> Suggestion:
                return await provider.suggest_name_category(request)

            return call

        return await self._run(
            caller,
            "NAME_CATEGORY_SUGGESTION",
            idempotency_key,
            correlation_id,
            raw_image_reference=None,
            texts=(("text", request.text),),
            make_call=make_call,
            shape=lambda s, t: shape_listing(_as_listing(s), threshold=t, max_items=1),
            unavailable=_unavailable_listing,
        )

    async def generate_description(
        self,
        caller: Caller,
        request: DescriptionRequest,
        *,
        idempotency_key: str | None,
        correlation_id: str,
    ) -> AnalysisResult:
        def make_call(_: str | None) -> Callable[[AiProvider], Awaitable[Suggestion]]:
            async def call(provider: AiProvider) -> Suggestion:
                return await provider.generate_description(request)

            return call

        texts = (("name", request.name), ("category_hint", request.category_hint or ""))
        return await self._run(
            caller,
            "DESCRIPTION_GENERATION",
            idempotency_key,
            correlation_id,
            raw_image_reference=None,
            texts=texts,
            make_call=make_call,
            shape=lambda s, t: shape_description(_as_description(s), threshold=t),
            unavailable=_unavailable_description,
        )

    async def suggest_listing(
        self,
        caller: Caller,
        request: SuggestionRequest,
        *,
        idempotency_key: str | None,
        correlation_id: str,
    ) -> AnalysisResult:
        # One provider attempt produces the name suggestion and, when an item was found, a
        # description from the same provider. `holder` is reset on every attempt.
        holder: dict[str, DescriptionSuggestion | None] = {"description": None}

        def make_call(_: str | None) -> Callable[[AiProvider], Awaitable[Suggestion]]:
            async def call(provider: AiProvider) -> Suggestion:
                holder["description"] = None
                listing = await provider.suggest_listing(request)
                first = listing.items[0] if listing.items else None
                if first is not None:
                    holder["description"] = await provider.generate_description(
                        DescriptionRequest(name=first.name, category_hint=first.category_hint)
                    )
                return listing

            return call

        def shape(suggestion: Suggestion, threshold: float) -> Shaped:
            listing = shape_listing(_as_listing(suggestion), threshold=threshold, max_items=1)
            raw_description = holder["description"]
            description = (
                shape_description(raw_description, threshold=threshold)
                if raw_description is not None and listing.items
                else None
            )
            if description is not None and description.uncertainty == "no_suggestion":
                description = None
            overall = listing.overall_confidence
            uncertainty = listing.uncertainty
            if description is not None:
                overall = min(overall, description.confidence)
                if uncertainty == "none":
                    uncertainty = description.uncertainty
            return StructuredListingSuggestion(
                name_suggestion=listing.items[0] if listing.items else None,
                description_suggestion=description,
                overall_confidence=overall,
                uncertainty=uncertainty,
                provider=listing.provider,
            )

        return await self._run(
            caller,
            "STRUCTURED_LISTING_SUGGESTION",
            idempotency_key,
            correlation_id,
            raw_image_reference=None,
            texts=(("description", request.description),),
            make_call=make_call,
            shape=shape,
            unavailable=_unavailable_structured,
        )

    # ----------------------------------------------------------------- shared flow

    async def _run(
        self,
        caller: Caller,
        operation: AnalysisOperation,
        idempotency_key: str | None,
        correlation_id: str,
        *,
        raw_image_reference: str | None,
        texts: tuple[tuple[str, str], ...],
        make_call: Callable[[str | None], Callable[[AiProvider], Awaitable[Suggestion]]],
        shape: Callable[[Suggestion, float], Shaped],
        unavailable: Callable[[], Shaped],
    ) -> AnalysisResult:
        started = time.perf_counter()
        key = self._require_key(idempotency_key)

        existing = await self._idempotency.lookup(caller.organization_id, caller.user_id, key)
        if existing is not None:
            if existing.operation != operation:
                raise idempotency_key_reused()
            self._log(
                operation,
                "replayed",
                started,
                quota_decision="not_consumed",
                analysis_id=existing.analysis_id,
            )
            return _result(existing, replayed=True)

        policy = self._resolve_policy(operation)

        decision = await self._quota.check_and_increment(caller.organization_id, operation)
        if not decision.allowed:
            self._log(operation, "quota_exceeded", started, quota_decision="rejected")
            raise ai_quota_exceeded(decision.retry_after_seconds or policy.quota.window_seconds)

        image_reference_id: str | None = None
        image_bytes: bytes | None = None
        if raw_image_reference is not None:
            try:
                claims = await self._images.validate(raw_image_reference, caller.organization_id)
            except AppError as exc:
                self._log(
                    operation,
                    "invalid_reference",
                    started,
                    quota_decision="allowed",
                    error_code=exc.code,
                )
                raise
            image_reference_id = claims.reference_id
            image_bytes = await self._images.fetch_bytes(claims)

        try:
            build_call_plan(
                operation,
                DonorContent(texts=texts, image_bytes=image_bytes),
                self._settings.policy,
            )
            chain_result, attempt_count = await self._call_chain(
                policy, make_call(image_reference_id)
            )
        finally:
            image_bytes = None  # discard fetched bytes right after the call (FR-043)

        shaped: Shaped
        metadata: ModelMetadata
        outcome: Literal["suggested", "uncertain", "provider_unavailable"]
        if chain_result is None:
            shaped = unavailable()
            metadata = ModelMetadata(
                provider=_UNAVAILABLE_PROVIDER, model=_UNSPECIFIED, model_version=_UNSPECIFIED
            )
            outcome = "provider_unavailable"
        else:
            shaped = shape(chain_result.suggestion, policy.threshold)
            metadata = chain_result.model_metadata
            outcome = "suggested" if _summary(shaped)[1] == "none" else "uncertain"

        confidence, uncertainty = _summary(shaped)
        record = AiAnalysisRecord(
            analysis_id=self._new_id(),
            organization_id=caller.organization_id,
            requested_by_user_id=caller.user_id,
            operation=operation,
            image_reference_id=image_reference_id,
            model_metadata=metadata,
            usage_metadata=None,  # the chain reports none; never fabricated (FR-033)
            outcome=outcome,
            suggestion=shaped,
            confidence=confidence,
            uncertainty=uncertainty,
            created_at=self._clock(),
        )
        stored = await self._idempotency.insert_or_replay(
            record, idempotency_key=key, correlation_id=correlation_id
        )
        self._log(
            operation,
            outcome,
            started,
            provider=metadata.provider,
            attempt_count=attempt_count,
            quota_decision="allowed",
            analysis_id=stored.record.analysis_id,
        )
        return _result(stored.record, replayed=stored.replayed)

    def _log(
        self,
        operation: AnalysisOperation,
        outcome: str,
        started: float,
        *,
        provider: str | None = None,
        attempt_count: int | None = None,
        quota_decision: str | None = None,
        analysis_id: str | None = None,
        error_code: str | None = None,
    ) -> None:
        """One allow-listed log line per analysis. Only these scalar fields, never content."""
        if self._logger is None:
            return
        fields: dict[str, object] = {
            "operation": operation,
            "outcome": outcome,
            "latency_ms": round((time.perf_counter() - started) * 1000, 2),
            "provider": provider,
            "attempt_count": attempt_count,
            "quota_decision": quota_decision,
            "analysis_id": analysis_id,
            "error_code": error_code,
        }
        extra = {k: v for k, v in fields.items() if v is not None}
        self._logger.info("analysis completed", extra=extra)

    def _require_key(self, idempotency_key: str | None) -> str:
        key = (idempotency_key or "").strip()
        if not key:
            raise idempotency_key_required()
        if len(key) > _MAX_IDEMPOTENCY_KEY_LENGTH:
            raise AppError("VALIDATION_FAILED", "The request failed validation.", 422)
        return key

    def _resolve_policy(self, operation: AnalysisOperation) -> _Policy:
        """Fail closed with POLICY_NOT_CONFIGURED when any required value is unset."""
        policy = self._settings.policy
        quotas = policy.quota_policies
        quota = None if quotas is None else quotas.get(operation)
        threshold = policy.low_confidence_threshold
        if quota is None or threshold is None:
            raise policy_not_configured()
        configured = policy.provider_chains is not None and operation in policy.provider_chains
        chain = create_provider_chain(self._settings, operation, require_real=configured)
        return _Policy(chain=chain, quota=quota, threshold=threshold)

    async def _call_chain(
        self, policy: _Policy, call: Callable[[AiProvider], Awaitable[Suggestion]]
    ) -> tuple[ChainResult | None, int]:
        """Return the chain result (None when exhausted) and the number of provider attempts."""
        try:
            result = await run_chain(
                policy.chain.providers,
                call,
                timeout_ms=policy.chain.timeout_ms,
                max_attempts_per_provider=policy.chain.max_attempts_per_provider,
                backoff=self._backoff,
                sleep=self._sleep,
            )
        except ChainExhausted as exc:
            return None, len(exc.attempts)
        return result, len(result.attempts)


# --------------------------------------------------------------------- helpers


def _as_listing(suggestion: Suggestion) -> ListingSuggestion:
    if not isinstance(suggestion, ListingSuggestion):
        raise TypeError("provider returned the wrong suggestion type")
    return suggestion


def _as_description(suggestion: Suggestion) -> DescriptionSuggestion:
    if not isinstance(suggestion, DescriptionSuggestion):
        raise TypeError("provider returned the wrong suggestion type")
    return suggestion


def _unavailable_listing() -> Shaped:
    return ListingSuggestion(
        items=[],
        overall_confidence=0.0,
        uncertainty="provider_unavailable",
        provider=_UNAVAILABLE_PROVIDER,
    )


def _unavailable_description() -> Shaped:
    return DescriptionSuggestion(description="", confidence=0.0, uncertainty="provider_unavailable")


def _unavailable_structured() -> Shaped:
    return StructuredListingSuggestion(
        overall_confidence=0.0, uncertainty="provider_unavailable", provider=_UNAVAILABLE_PROVIDER
    )


def _result(record: AiAnalysisRecord, *, replayed: bool) -> AnalysisResult:
    if record.suggestion is None:  # records written here always carry a suggestion
        raise TypeError("analysis record has no suggestion")
    response = AnalysisResponse(
        analysis_id=record.analysis_id,
        model_metadata=record.model_metadata,
        usage_metadata=record.usage_metadata,
        result=record.suggestion,
    )
    return AnalysisResult(
        response=response,
        replayed=replayed,
        provider_unavailable=record.outcome == "provider_unavailable",
    )
