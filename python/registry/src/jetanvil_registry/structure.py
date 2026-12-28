"""Strict JSON input and the language-neutral Draft 2020-12 boundary."""

import json
import math
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any

import rfc8785
from jsonschema import Draft202012Validator, FormatChecker


@dataclass(frozen=True)
class Issue:
    code: str
    path: str
    message: str
    severity: str = "error"


def pointer(parts) -> str:
    return "".join("/" + str(p).replace("~", "~0").replace("/", "~1") for p in parts)


def _unique_object(pairs: list[tuple[str, Any]]) -> dict:
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"duplicate JSON key: {key!r}")
        result[key] = value
    return result


def _finite(token: str) -> float:
    number = float(token)
    if not math.isfinite(number):
        raise ValueError(f"non-finite number: {token}")
    if number.is_integer() and abs(number) > 2**53 - 1:
        raise ValueError(f"unsafe integer: {token}")
    return number


def parse_json(raw: bytes) -> Any:
    return json.loads(raw.decode("utf-8"), object_pairs_hook=_unique_object,
                      parse_constant=_finite, parse_float=_finite)


@lru_cache(maxsize=1)
def validator() -> Draft202012Validator:
    # Use the authoritative checkout file in development, the bundled copy in wheels.
    here = Path(__file__).resolve()
    schema_path = here.with_name("v2.schema.json")
    if not schema_path.is_file():
        schema_path = here.parents[4] / "contracts/registry/v2.schema.json"
    schema = parse_json(schema_path.read_bytes())
    Draft202012Validator.check_schema(schema)
    return Draft202012Validator(schema, format_checker=FormatChecker(["date-time"]))


def validate_structure(data: Any) -> list[Issue]:
    errors = [
        Issue("schema", pointer(e.absolute_path), e.message)
        for e in validator().iter_errors(data)
    ]
    if not errors:
        try:
            # Reject lone surrogates and numbers outside the canonical digest domain.
            rfc8785.dumps(data)
        except (rfc8785.CanonicalizationError, UnicodeError) as exc:
            errors.append(Issue("canonical-json", "", str(exc)))
    return errors
