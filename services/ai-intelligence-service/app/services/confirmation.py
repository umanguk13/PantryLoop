"""Donor_Confirmation use case (FR-072, FR-073, FS-014, FS-015).

The caller's organization and user come from the authenticated context only. The server sets
`confirmed_by_user_id` and `confirmed_at`. Another organization's analysis is NOT_FOUND, the
same as a missing one, so existence never leaks.
"""

from __future__ import annotations

import re
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Literal, Protocol

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.api.dependencies import CallerContext
from app.core.errors import AppError, confirmation_already_recorded
from app.infrastructure.analysis_repository import ConfirmationAlreadyRecorded
from app.schemas.analysis import Confirmation

_FIELD_NAME = re.compile(r"^[A-Za-z][A-Za-z0-9_]{0,63}$")
_MAX_EDITED_FIELDS = 20


class ConfirmationRequest(BaseModel):
    """Client input. Identity and time are deliberately not accepted (extra is forbidden)."""

    model_config = ConfigDict(extra="forbid")

    decision: Literal["accepted", "edited_then_accepted", "rejected"]
    edited_fields: list[str] = Field(default_factory=list, max_length=_MAX_EDITED_FIELDS)

    @field_validator("edited_fields")
    @classmethod
    def _names_only(cls, value: list[str]) -> list[str]:
        for name in value:
            if not _FIELD_NAME.match(name):
                raise ValueError("edited_fields must be field names")
        return sorted(set(value))

    @model_validator(mode="after")
    def _consistent(self) -> ConfirmationRequest:
        if (self.decision == "edited_then_accepted") != bool(self.edited_fields):
            raise ValueError("edited_fields must be given exactly when decision is edited")
        return self


class ConfirmationResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    analysis_id: str
    decision: Literal["accepted", "edited_then_accepted", "rejected"]
    edited_fields: list[str]
    confirmed_by_user_id: str
    confirmed_at: datetime


class ConfirmationStore(Protocol):
    async def insert_confirmation(
        self, organization_id: str, analysis_id: str, confirmation: Confirmation
    ) -> bool: ...


def _not_found() -> AppError:
    return AppError("NOT_FOUND", "The resource was not found.", 404)


class ConfirmationService:
    def __init__(
        self,
        repository: ConfirmationStore,
        clock: Callable[[], datetime] = lambda: datetime.now(UTC),
    ) -> None:
        self._repository = repository
        self._clock = clock

    async def confirm(
        self, caller: CallerContext, analysis_id: str, request: ConfirmationRequest
    ) -> ConfirmationResponse:
        confirmation = Confirmation(
            decision=request.decision,
            edited_fields=tuple(request.edited_fields),
            confirmed_by_user_id=caller.user_id,
            confirmed_at=self._clock(),
        )
        try:
            found = await self._repository.insert_confirmation(
                caller.organization_id, analysis_id, confirmation
            )
        except ConfirmationAlreadyRecorded:
            raise confirmation_already_recorded() from None
        if not found:
            raise _not_found()
        return ConfirmationResponse(
            analysis_id=analysis_id,
            decision=confirmation.decision,
            edited_fields=list(confirmation.edited_fields),
            confirmed_by_user_id=confirmation.confirmed_by_user_id,
            confirmed_at=confirmation.confirmed_at,
        )
