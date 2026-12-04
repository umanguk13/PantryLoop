"""Property tests for the repository against real PostgreSQL as ai_rt (task 8.5).

Hypothesis drives synchronous examples in a worker thread. Each example schedules its async
repository calls on the test's event loop, where the real connection pool lives.
Organization rows are removed through ai_mig by the `org_ids` fixture.
"""

from __future__ import annotations

import asyncio
import itertools
import uuid
from collections.abc import Callable, Coroutine
from datetime import UTC, datetime
from typing import Any, TypeVar

import pytest
from hypothesis import HealthCheck, given, settings
from hypothesis import strategies as st

from app.infrastructure.analysis_repository import (
    AnalysisRepository,
    ConfirmationAlreadyRecorded,
)
from app.infrastructure.db import Database
from app.infrastructure.idempotency import IdempotencyStore
from app.schemas.analysis import AiAnalysisRecord, Confirmation, UsageMetadata
from app.schemas.suggestion import (
    DescriptionSuggestion,
    ListingSuggestion,
    StructuredListingSuggestion,
    SuggestedItem,
)
from tests.integration.test_repository import make_record

pytestmark = [
    pytest.mark.integration,
    # Hypothesis compares the global `random` state before and after each draw. Draws here run on
    # a worker thread while the asyncio loop thread runs database work, which can advance the
    # shared global `random` state. The strategies themselves use no `random`, so this one
    # deprecation check is a cross-thread false positive and is not treated as an error.
    pytest.mark.filterwarnings(
        "ignore:Do not use the `random` module inside strategies"
        ":hypothesis.errors.HypothesisDeprecationWarning"
    ),
]

T = TypeVar("T")

PBT = settings(
    max_examples=25,
    deadline=None,
    suppress_health_check=[HealthCheck.function_scoped_fixture, HealthCheck.too_slow],
)

_confidence = st.floats(min_value=0.0, max_value=1.0, allow_nan=False)
_uncertainty = st.sampled_from(
    ["none", "low_confidence", "unknown_item", "no_suggestion", "provider_unavailable"]
)
# Postgres text and jsonb reject NUL and lone surrogates; control characters are excluded too.
_text = st.text(alphabet=st.characters(blacklist_categories=("Cs", "Cc")), min_size=1, max_size=40)

_items = st.builds(
    SuggestedItem,
    name=_text,
    category_hint=st.none() | _text,
    confidence=_confidence,
    uncertainty=_uncertainty,
)
_descriptions = st.builds(
    DescriptionSuggestion,
    description=st.text(alphabet=st.characters(blacklist_categories=("Cs", "Cc")), max_size=80),
    confidence=_confidence,
    uncertainty=_uncertainty,
)
_suggestions = st.none() | st.one_of(
    st.builds(
        ListingSuggestion,
        items=st.lists(_items, max_size=3),
        overall_confidence=_confidence,
        uncertainty=_uncertainty,
        provider=st.just("stub"),
    ),
    _descriptions,
    st.builds(
        StructuredListingSuggestion,
        name_suggestion=st.none() | _items,
        description_suggestion=st.none() | _descriptions,
        overall_confidence=_confidence,
        uncertainty=_uncertainty,
        provider=st.just("stub"),
    ),
)
_usage = st.none() | st.builds(
    UsageMetadata,
    input_units=st.integers(min_value=0, max_value=10**6),
    output_units=st.integers(min_value=0, max_value=10**6),
    estimated_cost=st.floats(min_value=0.0, max_value=1e6, allow_nan=False),
    cost_currency=st.sampled_from(["INR", "USD", "EUR"]),
)
_created = st.datetimes(
    min_value=datetime(2020, 1, 1), max_value=datetime(2035, 1, 1), timezones=st.just(UTC)
)
_keys = st.text(alphabet=st.characters(blacklist_categories=("Cs", "Cc")), min_size=1, max_size=64)
_confirmations = st.builds(
    Confirmation,
    decision=st.sampled_from(["accepted", "edited_then_accepted", "rejected"]),
    edited_fields=st.lists(_text, max_size=3).map(tuple),
    confirmed_by_user_id=st.uuids().map(str),
    confirmed_at=_created,
)


# Unique ids without drawing on global randomness: a per-process namespace and a counter.
_NAMESPACE = uuid.uuid4()
_COUNTER = itertools.count()


def _next_id() -> str:
    return str(uuid.uuid5(_NAMESPACE, str(next(_COUNTER))))


@st.composite
def _records(draw: st.DrawFn, org: str) -> AiAnalysisRecord:
    suggestion = draw(_suggestions)
    base = make_record(
        org,
        usage=draw(_usage),
        suggestion=suggestion,
        outcome=draw(st.sampled_from(["suggested", "uncertain", "provider_unavailable"])),
        uncertainty=draw(_uncertainty),
        created_at=draw(_created),
        analysis_id=_next_id(),
        user_id=_next_id(),
    )
    return base.model_copy(update={"confidence": draw(_confidence)})


class _Bridge:
    """Runs coroutines on the test's loop from the Hypothesis worker thread."""

    def __init__(self, loop: asyncio.AbstractEventLoop) -> None:
        self._loop = loop

    def run(self, coro: Coroutine[Any, Any, T]) -> T:
        return asyncio.run_coroutine_threadsafe(coro, self._loop).result(timeout=30)


async def _in_worker(body: Callable[[_Bridge], None]) -> None:
    bridge = _Bridge(asyncio.get_running_loop())
    await asyncio.to_thread(body, bridge)


# Feature: pl-005-ai-intelligence, Property 6: Usage metadata is a faithful passthrough
# Feature: pl-005-ai-intelligence, Property 12: Exactly one AiAnalysisRecord per completed operation
# **Validates: Requirements FR-032, FR-033, FR-070, API-006**
async def test_record_round_trip_is_faithful(database: Database, org_ids: list[str]) -> None:
    repo = AnalysisRepository(database)

    def body(bridge: _Bridge) -> None:
        @PBT
        @given(data=st.data())
        def check(data: st.DataObject) -> None:
            org = _next_id()
            org_ids.append(org)
            record = data.draw(_records(org))
            bridge.run(repo.insert_record(record, correlation_id="corr-prop-rt"))
            stored = bridge.run(repo.get(org, record.analysis_id))
            assert stored == record
            assert stored is not None
            assert stored.usage_metadata == record.usage_metadata  # absent stays absent

        check()

    await _in_worker(body)


# Feature: pl-005-ai-intelligence, Property 14: AiAnalysisRecord reads are isolated by organization
# **Validates: Requirements SEC-003, API-007**
async def test_reads_are_isolated_between_any_two_organizations(
    database: Database, org_ids: list[str]
) -> None:
    repo = AnalysisRepository(database)

    def body(bridge: _Bridge) -> None:
        @PBT
        @given(data=st.data(), confirmation=_confirmations)
        def check(data: st.DataObject, confirmation: Confirmation) -> None:
            org, other = _next_id(), _next_id()
            org_ids.extend([org, other])
            record = data.draw(_records(org))
            bridge.run(repo.insert_record(record, correlation_id="corr-prop-iso"))

            assert bridge.run(repo.get(other, record.analysis_id)) is None
            assert bridge.run(repo.list_for_organization(other, limit=10)) == []
            assert (
                bridge.run(repo.insert_confirmation(other, record.analysis_id, confirmation))
                is False
            )
            owned = bridge.run(repo.get(org, record.analysis_id))
            assert owned == record  # the other tenant's attempt changed nothing
            listed = bridge.run(repo.list_for_organization(org, limit=10))
            assert [r.analysis_id for r in listed] == [record.analysis_id]

        check()

    await _in_worker(body)


# Feature: pl-005-ai-intelligence, Property 12: Idempotent replay writes no extra record
# **Validates: Requirements FR-070, FR-074, API-006, API-007**
async def test_replay_of_any_key_writes_one_row(
    database: Database, org_ids: list[str], mig_conn: Any
) -> None:
    store = IdempotencyStore(database, AnalysisRepository(database))

    def body(bridge: _Bridge) -> None:
        @PBT
        @given(data=st.data(), key=_keys, replays=st.integers(min_value=1, max_value=3))
        def check(data: st.DataObject, key: str, replays: int) -> None:
            org = _next_id()
            org_ids.append(org)
            first = data.draw(_records(org))
            created = bridge.run(
                store.insert_or_replay(first, idempotency_key=key, correlation_id="c-prop-0")
            )
            assert created.replayed is False
            for i in range(replays):
                retry = data.draw(_records(org)).model_copy(
                    update={"requested_by_user_id": first.requested_by_user_id}
                )
                again = bridge.run(
                    store.insert_or_replay(retry, idempotency_key=key, correlation_id=f"c-{i}")
                )
                assert again.replayed is True
                assert again.record == first
            row = mig_conn.execute(
                "SELECT count(*) FROM ai.ai_analysis_record WHERE organization_id = %s",
                (org,),
            ).fetchone()
            assert row is not None
            assert row[0] == 1

        check()

    await _in_worker(body)


# Feature: pl-005-ai-intelligence, Property 12: at most one confirmation per analysis
# **Validates: Requirements FR-074, FR-075**
async def test_at_most_one_confirmation_per_analysis(
    database: Database, org_ids: list[str]
) -> None:
    repo = AnalysisRepository(database)

    def body(bridge: _Bridge) -> None:
        @PBT
        @given(
            data=st.data(),
            attempts=st.lists(_confirmations, min_size=2, max_size=4),
        )
        def check(data: st.DataObject, attempts: list[Confirmation]) -> None:
            org = _next_id()
            org_ids.append(org)
            record = data.draw(_records(org))
            bridge.run(repo.insert_record(record, correlation_id="corr-prop-conf"))

            assert (
                bridge.run(repo.insert_confirmation(org, record.analysis_id, attempts[0])) is True
            )
            for later in attempts[1:]:
                with pytest.raises(ConfirmationAlreadyRecorded):
                    bridge.run(repo.insert_confirmation(org, record.analysis_id, later))
            stored = bridge.run(repo.get(org, record.analysis_id))
            assert stored is not None
            assert stored.confirmation == attempts[0]

        check()

    await _in_worker(body)
