"""Constraint tests: idempotency uniqueness under concurrency (SEC-007, Property 12 write count)."""

from __future__ import annotations

import threading
import uuid
from collections.abc import Callable

import psycopg
import pytest
from psycopg import errors

pytestmark = pytest.mark.integration

Conn = psycopg.Connection[tuple[object, ...]]

_INSERT = """
INSERT INTO ai.ai_analysis_record
 (analysis_id, organization_id, requested_by_user_id, operation, provider_name,
  model_identifier, model_version, outcome, confidence, uncertainty, idempotency_key,
  correlation_id)
VALUES (%s, %s, %s, 'NAME_CATEGORY_SUGGESTION', 'stub', 'stub', '0', 'uncertain', 0,
        'no_suggestion', %s, 'corr-constraints-test')
"""


def test_concurrent_inserts_with_same_idempotency_key_yield_one_success(
    new_rt_conn: Callable[[], Conn], mig_conn: Conn
) -> None:
    org, user, key = uuid.uuid4(), uuid.uuid4(), f"idem-{uuid.uuid4()}"
    attempts = 8
    barrier = threading.Barrier(attempts)
    outcomes: list[str] = []
    lock = threading.Lock()
    conns = [new_rt_conn() for _ in range(attempts)]

    def attempt(conn: Conn) -> None:
        barrier.wait(timeout=10)
        try:
            conn.execute(_INSERT, (uuid.uuid4(), org, user, key))
            result = "ok"
        except errors.UniqueViolation:
            result = "unique_violation"
        except Exception as exc:
            result = type(exc).__name__
        with lock:
            outcomes.append(result)

    threads = [threading.Thread(target=attempt, args=(c,)) for c in conns]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=30)
    try:
        assert outcomes.count("ok") == 1, outcomes
        assert outcomes.count("unique_violation") == attempts - 1, outcomes
        row = (
            conns[0]
            .execute(
                "SELECT count(*) FROM ai.ai_analysis_record "
                "WHERE organization_id = %s AND requested_by_user_id = %s AND idempotency_key = %s",
                (org, user, key),
            )
            .fetchone()
        )
        assert row == (1,)
    finally:
        mig_conn.execute("DELETE FROM ai.ai_analysis_record WHERE organization_id = %s", (org,))


def test_same_key_is_allowed_for_a_different_organization_or_user_and_null_key_never_collides(
    rt_conn: Conn, mig_conn: Conn
) -> None:
    org_a, org_b, user = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    key = f"idem-{uuid.uuid4()}"
    try:
        rt_conn.execute(_INSERT, (uuid.uuid4(), org_a, user, key))
        rt_conn.execute(_INSERT, (uuid.uuid4(), org_b, user, key))
        rt_conn.execute(_INSERT, (uuid.uuid4(), org_a, uuid.uuid4(), key))
        rt_conn.execute(_INSERT, (uuid.uuid4(), org_a, user, None))
        rt_conn.execute(_INSERT, (uuid.uuid4(), org_a, user, None))
        with pytest.raises(errors.UniqueViolation):
            rt_conn.execute(_INSERT, (uuid.uuid4(), org_a, user, key))
    finally:
        mig_conn.execute(
            "DELETE FROM ai.ai_analysis_record WHERE organization_id = ANY(%s)", ([org_a, org_b],)
        )
