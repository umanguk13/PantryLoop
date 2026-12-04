"""PostgreSQL access for schema `ai` as runtime role `ai_rt` (no DDL, DML on own schema only).

The DSN is a SecretStr from configuration. It is never logged, repr'd or put in errors.
Repositories depend on the small `Connection`/`ConnectionProvider` protocols below, so
unit tests can substitute a fake connection that records SQL and parameters.
"""

from __future__ import annotations

from collections.abc import AsyncIterator, Sequence
from contextlib import AbstractAsyncContextManager, asynccontextmanager
from typing import Any, Protocol

from psycopg_pool import AsyncConnectionPool
from pydantic import SecretStr

RUNTIME_ROLE = "ai_rt"
SCHEMA = "ai"


class Cursor(Protocol):
    async def fetchone(self) -> tuple[Any, ...] | None: ...

    async def fetchall(self) -> list[tuple[Any, ...]]: ...


class Connection(Protocol):
    async def execute(self, query: str, params: Sequence[object] | None = None) -> Cursor: ...


class ConnectionProvider(Protocol):
    def connection(self) -> AbstractAsyncContextManager[Connection]:
        """One transaction: commit on clean exit, roll back on exception."""
        ...


class Database:
    """Async pool bound to role ai_rt with search_path=ai."""

    def __init__(self, dsn: SecretStr, *, min_size: int = 1, max_size: int = 5) -> None:
        self._dsn = dsn
        self._min_size = min_size
        self._max_size = max_size
        self._pool: AsyncConnectionPool | None = None

    def __repr__(self) -> str:
        return "Database(role='ai_rt', schema='ai')"  # never include the DSN

    async def open(self) -> None:
        if self._pool is not None:
            return
        pool = AsyncConnectionPool(
            self._dsn.get_secret_value(),
            min_size=self._min_size,
            max_size=self._max_size,
            # kwargs override the DSN user, so the role is always ai_rt.
            kwargs={"user": RUNTIME_ROLE, "options": f"-c search_path={SCHEMA}"},
            open=False,
        )
        await pool.open(wait=False)
        self._pool = pool

    async def close(self) -> None:
        if self._pool is not None:
            await self._pool.close()
            self._pool = None

    async def is_ready(self) -> bool:
        """True when a trivial query succeeds. Never raises driver text to the caller."""
        try:
            async with self.connection() as conn:
                cursor = await conn.execute("SELECT 1")
                return await cursor.fetchone() is not None
        except Exception:
            return False

    @asynccontextmanager
    async def connection(self) -> AsyncIterator[Connection]:
        if self._pool is None:
            raise RuntimeError("Database is not open")
        async with self._pool.connection() as conn:
            yield conn
