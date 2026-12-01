"""Role privilege tests (testing.md Database tests; SEC-007, SEC-008)."""

from __future__ import annotations

import uuid

import psycopg
import pytest
from psycopg import errors

from .conftest import OTHER_SCHEMAS

pytestmark = pytest.mark.integration

Conn = psycopg.Connection[tuple[object, ...]]

_INSERT = """
INSERT INTO ai.ai_analysis_record
 (analysis_id, organization_id, requested_by_user_id, operation, provider_name,
  model_identifier, model_version, outcome, confidence, uncertainty, correlation_id)
VALUES (%s, %s, %s, 'NAME_CATEGORY_SUGGESTION', 'stub', 'stub', '0', 'uncertain', 0,
        'no_suggestion', 'corr-roles-test')
"""


@pytest.mark.parametrize(
    "ddl",
    [
        "CREATE TABLE ai.rt_ddl_probe (id int)",
        "CREATE TABLE public.rt_ddl_probe (id int)",
        "ALTER TABLE ai.ai_analysis_record ADD COLUMN rt_probe int",
        "DROP TABLE ai.quota_counter",
        "TRUNCATE ai.ai_analysis_record",
        "CREATE SCHEMA rt_probe_schema",
    ],
)
def test_runtime_role_cannot_run_ddl(rt_conn: Conn, ddl: str) -> None:
    with pytest.raises((errors.InsufficientPrivilege, errors.UndefinedTable)) as exc:
        rt_conn.execute(ddl)
    assert isinstance(exc.value, errors.InsufficientPrivilege), "must be a privilege failure"


@pytest.mark.parametrize("schema", OTHER_SCHEMAS)
def test_runtime_role_has_no_access_to_other_schemas(rt_conn: Conn, schema: str) -> None:
    row = rt_conn.execute(
        "SELECT has_schema_privilege(current_user, %s, 'USAGE')", (schema,)
    ).fetchone()
    assert row == (False,)
    with pytest.raises(errors.InsufficientPrivilege):
        rt_conn.execute(f"SELECT 1 FROM {schema}.audit_event LIMIT 1")  # noqa: S608


@pytest.mark.parametrize("schema", OTHER_SCHEMAS)
def test_migration_role_has_no_access_to_other_schemas(mig_conn: Conn, schema: str) -> None:
    row = mig_conn.execute(
        "SELECT has_schema_privilege(current_user, %s, 'USAGE')", (schema,)
    ).fetchone()
    assert row == (False,)
    with pytest.raises(errors.InsufficientPrivilege):
        mig_conn.execute(f"SELECT 1 FROM {schema}.audit_event LIMIT 1")  # noqa: S608


@pytest.mark.parametrize("table", ["ai_analysis_record", "analysis_confirmation"])
@pytest.mark.parametrize("verb", ["UPDATE", "DELETE", "TRUNCATE"])
def test_runtime_role_cannot_modify_append_only_tables(
    rt_conn: Conn, mig_conn: Conn, table: str, verb: str
) -> None:
    analysis_id = uuid.uuid4()
    rt_conn.execute(_INSERT, (analysis_id, uuid.uuid4(), uuid.uuid4()))
    try:
        if verb == "UPDATE":
            column = "decision" if table == "analysis_confirmation" else "confidence"
            value = "'rejected'" if table == "analysis_confirmation" else "1"
            sql = f"UPDATE ai.{table} SET {column} = {value}"  # noqa: S608
        elif verb == "DELETE":
            sql = f"DELETE FROM ai.{table}"  # noqa: S608
        else:
            sql = f"TRUNCATE ai.{table}"
        with pytest.raises(errors.InsufficientPrivilege):
            rt_conn.execute(sql)
        # The inserted row is still present.
        row = rt_conn.execute(
            "SELECT count(*) FROM ai.ai_analysis_record WHERE analysis_id = %s", (analysis_id,)
        ).fetchone()
        assert row == (1,)
    finally:
        mig_conn.execute("DELETE FROM ai.ai_analysis_record WHERE analysis_id = %s", (analysis_id,))


def test_runtime_role_holds_only_select_and_insert_on_append_only_tables(rt_conn: Conn) -> None:
    for table in ("ai.ai_analysis_record", "ai.analysis_confirmation"):
        granted = {
            priv
            for priv in ("SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES")
            if rt_conn.execute(
                "SELECT has_table_privilege(current_user, %s, %s)", (table, priv)
            ).fetchone()
            == (True,)
        }
        assert granted == {"SELECT", "INSERT"}, table
