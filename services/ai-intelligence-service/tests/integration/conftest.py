"""Fixtures for database integration tests against the local PostgreSQL container.

Connection settings come from the environment, then from the repository `.env` file
(`POSTGRES_PORT`, `POSTGRES_DB`, `AI_RT_PASSWORD`, `AI_MIG_PASSWORD`). If the database is
unreachable or the migration is not applied, every test here is skipped with the reason.
Passwords are never printed.
"""

from __future__ import annotations

import asyncio
import os
import selectors
import sys
from collections.abc import AsyncIterator, Callable, Iterator
from pathlib import Path

import psycopg
import pytest
from psycopg.conninfo import make_conninfo
from pydantic import SecretStr

from app.infrastructure.db import Database

OTHER_SCHEMAS = (
    "organization",
    "donation",
    "matching",
    "reservation",
    "fulfillment",
    "notification",
    "impact",
)

_REPO_ROOT = Path(__file__).resolve().parents[4]


def _dotenv() -> dict[str, str]:
    values: dict[str, str] = {}
    path = _REPO_ROOT / ".env"
    if not path.is_file():
        return values
    for line in path.read_text(encoding="utf-8").splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#") or "=" not in stripped:
            continue
        key, _, value = stripped.partition("=")
        values[key.strip()] = value.strip().strip("\"'")
    return values


def _setting(name: str, default: str | None = None) -> str | None:
    return os.environ.get(name) or _dotenv().get(name) or default


def _connect(role: str, password_var: str) -> psycopg.Connection[tuple[object, ...]]:
    password = _setting(password_var)
    if not password:
        pytest.skip(f"{password_var} is not set in the environment or .env")
    return psycopg.connect(
        host=_setting("POSTGRES_HOST", "127.0.0.1"),
        port=int(_setting("POSTGRES_PORT", "5433") or "5433"),
        dbname=_setting("POSTGRES_DB", "pantryloop"),
        user=role,
        password=password,
        connect_timeout=3,
        autocommit=True,
    )


@pytest.fixture(scope="session")
def _db_ready() -> None:
    """Skip the whole suite with a clear reason if the DB or migration is missing."""
    try:
        with _connect("ai_mig", "AI_MIG_PASSWORD") as conn:
            row = conn.execute("SELECT to_regclass('ai.ai_analysis_record')").fetchone()
    except psycopg.OperationalError as exc:
        first_line = str(exc).strip().splitlines()[0] if str(exc).strip() else "no detail"
        pytest.skip(
            f"PostgreSQL container unreachable (run docker compose up -d --wait): {first_line}"
        )
    if row is None or row[0] is None:
        pytest.skip("ai.ai_analysis_record missing: apply migrations/0001 as ai_mig first")


@pytest.fixture
def rt_conn(_db_ready: None) -> Iterator[psycopg.Connection[tuple[object, ...]]]:
    conn = _connect("ai_rt", "AI_RT_PASSWORD")
    try:
        yield conn
    finally:
        conn.close()


@pytest.fixture
def mig_conn(_db_ready: None) -> Iterator[psycopg.Connection[tuple[object, ...]]]:
    conn = _connect("ai_mig", "AI_MIG_PASSWORD")
    try:
        yield conn
    finally:
        conn.close()


@pytest.fixture
def new_rt_conn(_db_ready: None) -> Iterator[Callable[[], psycopg.Connection[tuple[object, ...]]]]:
    opened: list[psycopg.Connection[tuple[object, ...]]] = []

    def factory() -> psycopg.Connection[tuple[object, ...]]:
        conn = _connect("ai_rt", "AI_RT_PASSWORD")
        opened.append(conn)
        return conn

    yield factory
    for conn in opened:
        conn.close()


def pytest_asyncio_loop_factories(
    config: pytest.Config, item: pytest.Item
) -> dict[str, Callable[[], asyncio.AbstractEventLoop]]:
    """psycopg async cannot run on the Windows default ProactorEventLoop."""
    if sys.platform == "win32":
        return {"selector": lambda: asyncio.SelectorEventLoop(selectors.SelectSelector())}
    return {"default": asyncio.new_event_loop}


@pytest.fixture
async def database(_db_ready: None) -> AsyncIterator[Database]:
    """Real `Database` pool as ai_rt (the role is forced by the pool, not by this DSN)."""
    password = _setting("AI_RT_PASSWORD")
    assert password  # _db_ready already skipped when AI_MIG_PASSWORD is missing
    dsn = make_conninfo(
        host=_setting("POSTGRES_HOST", "127.0.0.1"),
        port=int(_setting("POSTGRES_PORT", "5433") or "5433"),
        dbname=_setting("POSTGRES_DB", "pantryloop"),
        user="ai_rt",
        password=password,
        connect_timeout=5,
    )
    db = Database(SecretStr(dsn), min_size=1, max_size=8)
    await db.open()
    try:
        yield db
    finally:
        await db.close()


@pytest.fixture
def org_ids(mig_conn: psycopg.Connection[tuple[object, ...]]) -> Iterator[list[str]]:
    """Organization ids the test used. Their rows are removed via ai_mig afterwards.

    The test appends every organization id it writes under.
    """
    used: list[str] = []
    yield used
    if used:
        mig_conn.execute(
            "DELETE FROM ai.analysis_confirmation WHERE analysis_id IN "
            "(SELECT analysis_id FROM ai.ai_analysis_record "
            "WHERE organization_id = ANY(%s::uuid[]))",
            (used,),
        )
        mig_conn.execute(
            "DELETE FROM ai.ai_analysis_record WHERE organization_id = ANY(%s::uuid[])", (used,)
        )
