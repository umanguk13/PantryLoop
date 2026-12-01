"""Suggestion models. Every value is a suggestion the donor must confirm.

Deliberately absent: food-safety, expiry, temperature, quantity and eligibility fields.
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

Uncertainty = Literal[
    "none", "low_confidence", "unknown_item", "no_suggestion", "provider_unavailable"
]


class SuggestedItem(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=120)
    category_hint: str | None = Field(default=None, max_length=60)
    confidence: float = Field(ge=0.0, le=1.0)
    uncertainty: Uncertainty


class ListingSuggestion(BaseModel):
    model_config = ConfigDict(extra="forbid")

    items: list[SuggestedItem] = Field(default_factory=list, max_length=20)
    overall_confidence: float = Field(ge=0.0, le=1.0)
    uncertainty: Uncertainty
    provider: str = Field(min_length=1, max_length=40)
    is_suggestion_only: Literal[True] = True


class SuggestionRequest(BaseModel):
    """Input to a provider. Carries no address, contact or image bytes in the skeleton."""

    model_config = ConfigDict(extra="forbid")

    description: str = Field(min_length=1, max_length=500)


class ImageAnalysisRequest(BaseModel):
    """Input for image analysis. Carries an opaque Image_Reference, never image bytes."""

    model_config = ConfigDict(extra="forbid")

    image_reference: str = Field(min_length=1, max_length=2048)


class NameCategoryRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    text: str = Field(min_length=1, max_length=500)


class DescriptionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=120)
    category_hint: str | None = Field(default=None, max_length=60)


class DescriptionSuggestion(BaseModel):
    model_config = ConfigDict(extra="forbid")

    description: str = Field(min_length=0, max_length=1000)
    confidence: float = Field(ge=0.0, le=1.0)
    uncertainty: Uncertainty
    is_suggestion_only: Literal[True] = True


class StructuredListingSuggestion(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name_suggestion: SuggestedItem | None = None
    description_suggestion: DescriptionSuggestion | None = None
    overall_confidence: float = Field(ge=0.0, le=1.0)
    uncertainty: Uncertainty
    provider: str = Field(min_length=1, max_length=40)
    is_suggestion_only: Literal[True] = True
