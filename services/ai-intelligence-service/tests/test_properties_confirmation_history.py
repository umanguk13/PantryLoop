"""Property 13 (task 11.4) and history completeness/isolation (Property 14 related).

In-memory repository double, no database. PLATFORM_ADMIN is deferred, so it gets 403.

**Validates: Requirements FR-072, FR-073, FR-074, FR-075, FS-015, SEC-003, NFR-006**
"""

from __future__ import annotations

import json
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta

from fastapi.testclient import TestClient
from hypothesis import given, settings
from hypothesis import strategies as st

from app.core.auth import InMemoryAuthVerifier
from app.core.config import AiPolicyConfig, Settings
from app.infrastructure.analysis_repository import ConfirmationAlreadyRecorded
from app.main import create_app
from app.schemas.analysis import AiAnalysisRecord, Confirmation, ModelMetadata
from app.services.confirmation import ConfirmationService

ORG_A = "11111111-1111-4111-8111-111111111111"
ORG_B = "33333333-3333-4333-8333-333333333333"
USER = "22222222-2222-4222-8222-222222222222"
T0 = datetime(2026, 1, 1, tzinfo=UTC)
FIELDS = ("name", "category", "description")

PBT = settings(max_examples=20, deadline=None)


def _record(n: int, org: str, minute: int) -> AiAnalysisRecord:
    return AiAnalysisRecord(
        analysis_id=f"00000000-0000-4000-8000-{n:012d}",
        organization_id=org,
        requested_by_user_id=USER,
        operation="NAME_CATEGORY_SUGGESTION",
        model_metadata=ModelMetadata(provider="stub", model="stub", model_version="1"),
        outcome="uncertain",
        confidence=0.0,
        uncertainty="unknown_item",
        created_at=T0 + timedelta(minutes=minute),
    )


class _Repo:
    def __init__(self, records: list[AiAnalysisRecord]) -> None:
        self.records = records
        self.confirmations: dict[str, Confirmation] = {}

    async def get(self, organization_id: str, analysis_id: str) -> AiAnalysisRecord | None:
        for r in self.records:
            if r.organization_id == organization_id and r.analysis_id == analysis_id:
                c = self.confirmations.get(analysis_id)
                return r if c is None else r.model_copy(update={"confirmation": c})
        return None

    async def list_for_organization(
        self, organization_id: str, *, limit: int, after: tuple[datetime, str] | None = None
    ) -> list[AiAnalysisRecord]:
        rows = sorted(
            (r for r in self.records if r.organization_id == organization_id),
            key=lambda r: (r.created_at, r.analysis_id),
            reverse=True,
        )
        if after is not None:
            rows = [r for r in rows if (r.created_at, r.analysis_id) < after]
        return rows[:limit]

    async def insert_confirmation(
        self, organization_id: str, analysis_id: str, confirmation: Confirmation
    ) -> bool:
        if not any(
            r.organization_id == organization_id and r.analysis_id == analysis_id
            for r in self.records
        ):
            return False
        if analysis_id in self.confirmations:
            raise ConfirmationAlreadyRecorded
        self.confirmations[analysis_id] = confirmation
        return True


def _headers(org: str = ORG_A, role: str = "DONOR_ADMIN") -> dict[str, str]:
    return {
        "Authorization": "Bearer tok",
        "x-pl-membership": json.dumps({"organizationId": org, "role": role, "status": "ACTIVE"}),
    }


@contextmanager
def _client(repo: _Repo, limit: int = 3) -> Iterator[TestClient]:
    app = create_app(
        Settings(policy=AiPolicyConfig(history_default_limit=limit, history_max_limit=50))
    )
    verifier = InMemoryAuthVerifier()
    verifier.add_token("tok", USER)
    app.state.auth_verifier = verifier
    app.state.analysis_repository = repo
    app.state.confirmation_service = ConfirmationService(repo)
    with TestClient(app) as c:
        yield c


_decision = st.one_of(
    st.just({"decision": "accepted"}),
    st.just({"decision": "rejected"}),
    st.lists(st.sampled_from(FIELDS), min_size=1, max_size=3, unique=True).map(
        lambda f: {"decision": "edited_then_accepted", "edited_fields": f}
    ),
)


@PBT
@given(decisions=st.lists(_decision, min_size=1, max_size=5))
def test_property_13_confirmation_recorded_exactly_once(
    decisions: list[dict[str, object]],
) -> None:
    repo = _Repo([_record(1, ORG_A, 1)])
    aid = repo.records[0].analysis_id
    url = f"/api/v1/ai/analyses/{aid}/confirmation"
    with _client(repo) as client:
        # Never inferred: reading before any action shows no confirmation.
        before = client.get(f"/api/v1/ai/analyses/{aid}", headers=_headers()).json()
        assert before["confirmation"] is None
        statuses = [client.post(url, json=d, headers=_headers()).status_code for d in decisions]
        after = client.get(f"/api/v1/ai/analyses/{aid}", headers=_headers()).json()
    assert statuses == [201] + [409] * (len(decisions) - 1)
    first = decisions[0]
    assert len(repo.confirmations) == 1
    stored = repo.confirmations[aid]
    assert stored.decision == first["decision"]
    assert after["confirmation"]["decision"] == first["decision"]
    assert after["confirmation"]["confirmed_by_user_id"] == USER
    # edited_fields is non-empty if and only if the decision is edited_then_accepted.
    assert bool(stored.edited_fields) == (stored.decision == "edited_then_accepted")


@PBT
@given(decision=_decision)
def test_confirmation_by_other_organization_is_not_found_and_records_nothing(
    decision: dict[str, object],
) -> None:
    repo = _Repo([_record(1, ORG_A, 1)])
    url = f"/api/v1/ai/analyses/{repo.records[0].analysis_id}/confirmation"
    with _client(repo) as client:
        resp = client.post(url, json=decision, headers=_headers(org=ORG_B))
    assert resp.status_code == 404
    assert repo.confirmations == {}


@PBT
@given(
    spec=st.lists(
        st.tuples(st.sampled_from([ORG_A, ORG_B]), st.integers(0, 4)), min_size=0, max_size=25
    ),
    limit=st.integers(1, 6),
)
def test_history_pagination_is_complete_disjoint_and_tenant_isolated(
    spec: list[tuple[str, int]], limit: int
) -> None:
    records = [_record(n, org, minute) for n, (org, minute) in enumerate(spec, start=1)]
    expected = {r.analysis_id for r in records if r.organization_id == ORG_A}
    ids: list[str] = []
    with _client(_Repo(records)) as client:
        cursor: str | None = None
        for _ in range(len(records) + 2):
            params: dict[str, str | int] = {"limit": limit}
            if cursor is not None:
                params["cursor"] = cursor
            resp = client.get("/api/v1/ai/analyses", params=params, headers=_headers())
            assert resp.status_code == 200
            body = resp.json()
            assert len(body["items"]) <= limit
            assert {i["organization_id"] for i in body["items"]} <= {ORG_A}
            ids.extend(i["analysis_id"] for i in body["items"])
            cursor = body["nextCursor"]
            if cursor is None:
                break
        else:
            raise AssertionError("pagination did not terminate")
        # Direct reads of other tenants' records are indistinguishable from missing.
        for r in records:
            if r.organization_id == ORG_B:
                got = client.get(f"/api/v1/ai/analyses/{r.analysis_id}", headers=_headers())
                assert got.status_code == 404
        admin = client.get("/api/v1/ai/analyses", headers=_headers(role="PLATFORM_ADMIN"))
        assert admin.status_code == 403
    assert len(ids) == len(set(ids))
    assert set(ids) == expected
