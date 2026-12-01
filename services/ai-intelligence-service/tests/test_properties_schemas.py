"""Property tests for schema invariants.

Property 1: response schemas never carry a forbidden claim and always mark suggestions as
suggestions.
Property 2: confidence is always in [0, 1]; construction outside that range always fails.

**Validates: Requirements FR-005, FR-006, FR-007, FR-010**
"""

from __future__ import annotations

import math
import re
from typing import Any

import pytest
from hypothesis import given
from hypothesis import strategies as st
from pydantic import BaseModel, ValidationError

from app.schemas.suggestion import (
    DescriptionSuggestion,
    ListingSuggestion,
    StructuredListingSuggestion,
    SuggestedItem,
)

FORBIDDEN = re.compile(
    r"safe|safety|expir|temperature|temp_|quantity|qty|contaminat|allergen|eligib",
    re.IGNORECASE,
)
UNCERTAINTY = st.sampled_from(["none", "low_confidence", "unknown_item", "no_suggestion"])
CONFIDENCE = st.floats(min_value=0.0, max_value=1.0, allow_nan=False)
TEXT = st.text(min_size=1, max_size=40)

ITEMS = st.builds(
    SuggestedItem,
    name=TEXT,
    category_hint=st.none() | st.text(max_size=60),
    confidence=CONFIDENCE,
    uncertainty=UNCERTAINTY,
)
DESCRIPTIONS = st.builds(
    DescriptionSuggestion,
    description=st.text(max_size=200),
    confidence=CONFIDENCE,
    uncertainty=UNCERTAINTY,
)
LISTINGS = st.builds(
    ListingSuggestion,
    items=st.lists(ITEMS, max_size=5),
    overall_confidence=CONFIDENCE,
    uncertainty=UNCERTAINTY,
    provider=TEXT,
)
STRUCTURED = st.builds(
    StructuredListingSuggestion,
    name_suggestion=st.none() | ITEMS,
    description_suggestion=st.none() | DESCRIPTIONS,
    overall_confidence=CONFIDENCE,
    uncertainty=UNCERTAINTY,
    provider=TEXT,
)
RESPONSES = st.one_of(LISTINGS, DESCRIPTIONS, STRUCTURED)


def _keys(value: Any) -> list[str]:
    """Every key in a nested dumped structure."""
    if isinstance(value, dict):
        return [str(k) for k in value] + [k for v in value.values() for k in _keys(v)]
    if isinstance(value, list):
        return [k for v in value for k in _keys(v)]
    return []


@given(RESPONSES)
def test_property_1_no_forbidden_claim_and_always_suggestion(response: BaseModel) -> None:
    dumped = response.model_dump()
    assert [k for k in _keys(dumped) if FORBIDDEN.search(k)] == []
    assert dumped["is_suggestion_only"] is True


@given(LISTINGS | DESCRIPTIONS | STRUCTURED, st.booleans())
def test_property_1_suggestion_flag_cannot_be_unset(response: BaseModel, flag: bool) -> None:
    payload = response.model_dump() | {"is_suggestion_only": flag}
    if flag:
        assert type(response).model_validate(payload).is_suggestion_only is True  # type: ignore[attr-defined]
    else:
        with pytest.raises(ValidationError):
            type(response).model_validate(payload)


@given(RESPONSES)
def test_property_2_confidence_always_in_unit_range(response: BaseModel) -> None:
    dumped = response.model_dump()

    def confidences(value: Any) -> list[float]:
        if isinstance(value, dict):
            found = [v for k, v in value.items() if "confidence" in k and v is not None]
            return found + [c for v in value.values() for c in confidences(v)]
        if isinstance(value, list):
            return [c for v in value for c in confidences(v)]
        return []

    values = confidences(dumped)
    assert values
    assert all(0.0 <= c <= 1.0 for c in values)


OUT_OF_RANGE = st.one_of(
    st.floats(max_value=0.0, exclude_max=True, allow_nan=False, allow_infinity=True),
    st.floats(min_value=1.0, exclude_min=True, allow_nan=False, allow_infinity=True),
    st.just(math.nan),
)


@given(OUT_OF_RANGE)
def test_property_2_out_of_range_confidence_always_fails(bad: float) -> None:
    with pytest.raises(ValidationError):
        SuggestedItem(name="rice", confidence=bad, uncertainty="none")
    with pytest.raises(ValidationError):
        DescriptionSuggestion(description="d", confidence=bad, uncertainty="none")
    with pytest.raises(ValidationError):
        ListingSuggestion(items=[], overall_confidence=bad, uncertainty="none", provider="stub")
    with pytest.raises(ValidationError):
        StructuredListingSuggestion(overall_confidence=bad, uncertainty="none", provider="stub")
