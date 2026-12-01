"""Analysis response, record and confirmation models.

Deliberately absent: food-safety, expiry, temperature, quantity and eligibility fields.
Image bytes, raw Image_Reference values and raw provider error text are never modelled here.
"""

from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from app.schemas.suggestion import (
    DescriptionSuggestion,
    ListingSuggestion,
    StructuredListingSuggestion,
    Uncertainty,
)

AnalysisOperation = Literal[
    "IMAGE_FOOD_ANALYSIS",
    "NAME_CATEGORY_SUGGESTION",
    "DESCRIPTION_GENERATION",
    "STRUCTURED_LISTING_SUGGESTION",
]


class ModelMetadata(BaseModel):
    model_config = ConfigDict(extra="forbid")

    provider: str = Field(min_length=1, max_length=40)
    model: str = Field(min_length=1, max_length=80)
    model_version: str = Field(min_length=1, max_length=40)


class UsageMetadata(BaseModel):
    model_config = ConfigDict(extra="forbid")

    input_units: int = Field(ge=0)
    output_units: int = Field(ge=0)
    estimated_cost: float = Field(ge=0)
    cost_currency: str = Field(min_length=3, max_length=3)


class AnalysisResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    analysis_id: str = Field(min_length=1, max_length=64)
    model_metadata: ModelMetadata
    usage_metadata: UsageMetadata | None = None
    result: ListingSuggestion | DescriptionSuggestion | StructuredListingSuggestion


class Confirmation(BaseModel):
    model_config = ConfigDict(extra="forbid")

    decision: Literal["accepted", "edited_then_accepted", "rejected"]
    edited_fields: tuple[str, ...] = ()  # field names only, never the edited values
    confirmed_by_user_id: str = Field(min_length=1, max_length=64)
    confirmed_at: datetime


class AiAnalysisRecord(BaseModel):
    model_config = ConfigDict(extra="forbid")

    analysis_id: str = Field(min_length=1, max_length=64)
    organization_id: str = Field(min_length=1, max_length=64)
    requested_by_user_id: str = Field(min_length=1, max_length=64)
    operation: AnalysisOperation
    image_reference_id: str | None = Field(default=None, max_length=128)  # opaque id only
    model_metadata: ModelMetadata
    usage_metadata: UsageMetadata | None = None
    outcome: Literal["suggested", "uncertain", "provider_unavailable"]
    suggestion: ListingSuggestion | DescriptionSuggestion | StructuredListingSuggestion | None = (
        None
    )
    confidence: float = Field(ge=0.0, le=1.0)
    uncertainty: Uncertainty
    created_at: datetime
    confirmation: Confirmation | None = None
