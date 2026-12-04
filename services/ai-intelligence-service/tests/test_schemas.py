"""Forbidden-field scan over every suggestion and analysis schema (FR-006, FR-007, AC-002)."""

from __future__ import annotations

import inspect
import re
from typing import Any

import pytest
from pydantic import BaseModel, ValidationError

from app.schemas import analysis, suggestion

FORBIDDEN = re.compile(
    r"safe|safety|expir|temperature|temp_|quantity|qty|contaminat|allergen|eligib",
    re.IGNORECASE,
)


def _models(module: Any) -> list[type[BaseModel]]:
    return [
        cls
        for _, cls in inspect.getmembers(module, inspect.isclass)
        if issubclass(cls, BaseModel) and cls.__module__ == module.__name__
    ]


ALL_MODELS = sorted(
    [*_models(suggestion), *_models(analysis)], key=lambda m: (m.__module__, m.__name__)
)

ITEM = {"name": "rice", "confidence": 0.5, "uncertainty": "none"}
DESCRIPTION = {"description": "cooked rice", "confidence": 0.5, "uncertainty": "none"}
LISTING = {
    "items": [ITEM],
    "overall_confidence": 0.5,
    "uncertainty": "none",
    "provider": "stub",
}
STRUCTURED = {
    "name_suggestion": ITEM,
    "description_suggestion": DESCRIPTION,
    "overall_confidence": 0.5,
    "uncertainty": "none",
    "provider": "stub",
}
VALID_PAYLOADS: dict[str, dict[str, Any]] = {
    "ListingSuggestion": LISTING,
    "DescriptionSuggestion": DESCRIPTION,
    "StructuredListingSuggestion": STRUCTURED,
}


def test_enumeration_covers_the_expected_models() -> None:
    names = {m.__name__ for m in ALL_MODELS}
    assert {
        "SuggestedItem",
        "ListingSuggestion",
        "ImageAnalysisRequest",
        "NameCategoryRequest",
        "DescriptionRequest",
        "DescriptionSuggestion",
        "StructuredListingSuggestion",
        "ModelMetadata",
        "UsageMetadata",
        "AnalysisResponse",
        "AiAnalysisRecord",
        "Confirmation",
    } <= names


@pytest.mark.parametrize("model", ALL_MODELS, ids=lambda m: m.__name__)
def test_no_forbidden_field_names(model: type[BaseModel]) -> None:
    offenders = [name for name in model.model_fields if FORBIDDEN.search(name)]
    assert offenders == [], f"{model.__name__} has forbidden fields: {offenders}"


@pytest.mark.parametrize("model", ALL_MODELS, ids=lambda m: m.__name__)
def test_model_forbids_extra_fields(model: type[BaseModel]) -> None:
    assert model.model_config.get("extra") == "forbid"


SUGGESTION_ONLY_MODELS = [m for m in ALL_MODELS if "is_suggestion_only" in m.model_fields]


def test_suggestion_only_models_are_found() -> None:
    assert {m.__name__ for m in SUGGESTION_ONLY_MODELS} == set(VALID_PAYLOADS)


@pytest.mark.parametrize("model", SUGGESTION_ONLY_MODELS, ids=lambda m: m.__name__)
def test_is_suggestion_only_rejects_false(model: type[BaseModel]) -> None:
    payload = VALID_PAYLOADS[model.__name__]
    assert model.model_validate(payload).is_suggestion_only is True  # type: ignore[attr-defined]
    with pytest.raises(ValidationError):
        model.model_validate({**payload, "is_suggestion_only": False})
