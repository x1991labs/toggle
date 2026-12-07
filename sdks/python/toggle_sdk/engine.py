"""Deterministic flag evaluation, a line-by-line port of ``@x1991/toggle-engine``.

The TypeScript engine is the reference. Every function here mirrors one in
``packages/engine/src`` and reproduces JavaScript semantics where Python differs:

* numbers compare and format as IEEE doubles (``int`` values are converted first),
  and ``String(number)`` follows ECMAScript ``Number::toString``;
* ``True`` and ``False`` are booleans, never numbers;
* truthiness follows JavaScript (``[]`` and ``{}`` are truthy);
* object keys iterate in JavaScript order (integer-like keys first);
* MurmurHash3 hashes the UTF-8 bytes JavaScript's ``TextEncoder`` would produce.

``sdks/python/tests/vectors.json`` is generated from the built TypeScript engine and
the test suite checks every case against this module.
"""

from __future__ import annotations

import hashlib
import math
import re
from dataclasses import dataclass
from typing import Any, Dict, Iterable, List, Mapping, Optional, Set, Tuple, Union

__all__ = [
    "ROLLOUT_SCALE",
    "RULESET_SCHEMA",
    "EvaluationDetail",
    "canonical_json",
    "compare_semver",
    "compute_bucket",
    "compute_ruleset_etag",
    "evaluate_all",
    "evaluate_flag",
    "infer_value_type",
    "js_number_to_string",
    "matches_flag_type",
    "matches_target_list",
    "murmur3_32",
    "parse_semver",
]

ROLLOUT_SCALE = 100_000
RULESET_SCHEMA = "toggle.ruleset/v1"

JsonValue = Any
Context = Mapping[str, Any]
Ruleset = Mapping[str, Any]


class _Undefined:
    """JavaScript ``undefined``: a missing property, distinct from ``None`` (null)."""

    _instance: Optional["_Undefined"] = None

    def __new__(cls) -> "_Undefined":
        if cls._instance is None:
            cls._instance = super().__new__(cls)
        return cls._instance

    def __repr__(self) -> str:
        return "undefined"

    def __bool__(self) -> bool:
        return False


UNDEFINED: Any = _Undefined()


class _JsTypeError(TypeError):
    """Raised where the JavaScript engine would throw a TypeError."""


# ---------------------------------------------------------------------------
# JavaScript value helpers
# ---------------------------------------------------------------------------


def _is_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _to_double(value: Union[int, float]) -> float:
    """Converts an int or float to the IEEE double JavaScript would hold."""
    if isinstance(value, float):
        return value
    try:
        return float(value)
    except OverflowError:
        return math.inf if value > 0 else -math.inf


def _is_plain_object(value: Any) -> bool:
    return isinstance(value, dict)


def _truthy(value: Any) -> bool:
    if value is None or value is UNDEFINED or value is False:
        return False
    if value is True:
        return True
    if _is_number(value):
        d = _to_double(value)
        return not (d == 0 or math.isnan(d))
    if isinstance(value, str):
        return len(value) > 0
    return True


def _strict_equal(a: Any, b: Any) -> bool:
    """JavaScript ``===`` for JSON values (objects compare by identity)."""
    if _is_number(a) and _is_number(b):
        return _to_double(a) == _to_double(b)
    if isinstance(a, bool) or isinstance(b, bool):
        return isinstance(a, bool) and isinstance(b, bool) and a == b
    if isinstance(a, str) and isinstance(b, str):
        return a == b
    if a is None or a is UNDEFINED or b is None or b is UNDEFINED:
        return a is b
    return a is b


def _js_typeof(value: Any) -> str:
    if value is UNDEFINED:
        return "undefined"
    if value is None:
        return "object"
    if isinstance(value, bool):
        return "boolean"
    if _is_number(value):
        return "number"
    if isinstance(value, str):
        return "string"
    return "object"


def _prop(obj: Any, name: str) -> Any:
    """JavaScript property read (``obj.name``) on parsed JSON data."""
    if obj is None or obj is UNDEFINED:
        raise _JsTypeError(f"Cannot read properties of {obj!r} (reading '{name}')")
    if isinstance(obj, dict):
        return obj[name] if name in obj else UNDEFINED
    if isinstance(obj, (list, tuple)):
        if name == "length":
            return len(obj)
        if _is_array_index(name) and int(name) < len(obj):
            return obj[int(name)]
        return UNDEFINED
    if isinstance(obj, str) and name == "length":
        return len(obj.encode("utf-16-le", "surrogatepass")) // 2
    return UNDEFINED


def _lookup(mapping: Any, key: Any) -> Any:
    """``mapping[key]`` on a parsed JSON object: own keys only, like the TypeScript engine."""
    if mapping is None or mapping is UNDEFINED:
        raise _JsTypeError("Cannot read properties of null or undefined")
    name = key if isinstance(key, str) else _template_str(key)
    if isinstance(mapping, dict):
        if name in mapping:
            return mapping[name]
        return UNDEFINED
    return _prop(mapping, name)


def _iterate(value: Any) -> List[Any]:
    """``for (const x of value)``: arrays only; anything else throws in practice."""
    if isinstance(value, (list, tuple)):
        return list(value)
    raise _JsTypeError("value is not iterable")


def _object_entries(value: Any) -> List[Tuple[str, Any]]:
    """``Object.entries`` in JavaScript property order."""
    if value is None or value is UNDEFINED:
        raise _JsTypeError("Cannot convert undefined or null to object")
    if isinstance(value, dict):
        return [(k, value[k]) for k in js_object_keys(value)]
    if isinstance(value, (list, tuple)):
        return [(str(i), v) for i, v in enumerate(value)]
    if isinstance(value, str):
        return [(str(i), ch) for i, ch in enumerate(value)]
    return []


def _is_array_index(key: str) -> bool:
    return bool(_ARRAY_INDEX_RE.fullmatch(key)) and int(key) < 4294967295


_ARRAY_INDEX_RE = re.compile(r"0|[1-9][0-9]*", re.ASCII)


def js_object_keys(obj: Mapping[str, Any]) -> List[str]:
    """Keys in the order JavaScript enumerates them: array indices ascending, then insertion order."""
    keys = list(obj.keys())
    indices = [k for k in keys if isinstance(k, str) and _is_array_index(k)]
    if not indices:
        return keys
    indices.sort(key=int)
    rest = [k for k in keys if not (isinstance(k, str) and _is_array_index(k))]
    return indices + rest


def js_number_to_string(value: Union[int, float]) -> str:
    """ECMAScript ``Number::toString(10)`` for an int or float."""
    x = _to_double(value)
    if math.isnan(x):
        return "NaN"
    if math.isinf(x):
        return "Infinity" if x > 0 else "-Infinity"
    if x == 0:
        return "0"
    sign = "-" if x < 0 else ""
    text = repr(abs(x))  # shortest round-trip digits, like JavaScript
    if "e" in text:
        mantissa, exp_text = text.split("e")
        exponent = int(exp_text)
    else:
        mantissa, exponent = text, 0
    if "." in mantissa:
        int_part, frac_part = mantissa.split(".")
    else:
        int_part, frac_part = mantissa, ""
    digits = int_part + frac_part
    n = len(int_part) + exponent
    stripped = digits.lstrip("0")
    n -= len(digits) - len(stripped)
    digits = stripped.rstrip("0")
    k = len(digits)
    if k <= n <= 21:
        out = digits + "0" * (n - k)
    elif 0 < n <= 21:
        out = digits[:n] + "." + digits[n:]
    elif -6 < n <= 0:
        out = "0." + "0" * (-n) + digits
    else:
        e = n - 1
        exp_str = ("+" if e >= 0 else "-") + str(abs(e))
        out = (digits if k == 1 else digits[0] + "." + digits[1:]) + "e" + exp_str
    return sign + out


def _template_str(value: Any) -> str:
    """JavaScript ``String(value)`` / template-literal conversion for JSON values."""
    if value is UNDEFINED:
        return "undefined"
    if value is None:
        return "null"
    if value is True:
        return "true"
    if value is False:
        return "false"
    if _is_number(value):
        return js_number_to_string(value)
    if isinstance(value, str):
        return value
    if isinstance(value, (list, tuple)):
        return ",".join("" if v is None or v is UNDEFINED else _template_str(v) for v in value)
    return "[object Object]"


def _utf8(text: str) -> bytes:
    """UTF-8 bytes as JavaScript's TextEncoder produces them (lone surrogates become U+FFFD)."""
    try:
        return text.encode("utf-8")
    except UnicodeEncodeError:
        # Re-pair surrogates written as two code points, replace lone ones.
        repaired = text.encode("utf-16-le", "surrogatepass").decode("utf-16-le", "replace")
        return repaired.encode("utf-8")


def _js_trim(text: str) -> str:
    return text.strip(_JS_WHITESPACE)


_JS_WHITESPACE = (
    "\u0009\u000a\u000b\u000c\u000d        "
    "          　﻿"
)

# ---------------------------------------------------------------------------
# Hashing (hash.ts)
# ---------------------------------------------------------------------------

_MASK32 = 0xFFFFFFFF


def murmur3_32(text: str, seed: int = 0) -> int:
    """Standard MurmurHash3-x86-32 over the UTF-8 bytes of ``text``; unsigned 32-bit result."""
    data = _utf8(text)
    length = len(data)
    nblocks = length >> 2
    h1 = seed & _MASK32
    c1 = 0xCC9E2D51
    c2 = 0x1B873593

    for i in range(nblocks):
        offset = i << 2
        k1 = data[offset] | (data[offset + 1] << 8) | (data[offset + 2] << 16) | (data[offset + 3] << 24)
        k1 = (k1 * c1) & _MASK32
        k1 = ((k1 << 15) | (k1 >> 17)) & _MASK32
        k1 = (k1 * c2) & _MASK32
        h1 ^= k1
        h1 = ((h1 << 13) | (h1 >> 19)) & _MASK32
        h1 = (h1 * 5 + 0xE6546B64) & _MASK32

    tail = nblocks << 2
    k1 = 0
    rem = length & 3
    if rem == 3:
        k1 ^= data[tail + 2] << 16
    if rem >= 2:
        k1 ^= data[tail + 1] << 8
    if rem >= 1:
        k1 ^= data[tail]
        k1 = (k1 * c1) & _MASK32
        k1 = ((k1 << 15) | (k1 >> 17)) & _MASK32
        k1 = (k1 * c2) & _MASK32
        h1 ^= k1

    h1 ^= length & _MASK32
    h1 ^= h1 >> 16
    h1 = (h1 * 0x85EBCA6B) & _MASK32
    h1 ^= h1 >> 13
    h1 = (h1 * 0xC2B2AE35) & _MASK32
    h1 ^= h1 >> 16
    return h1


def compute_bucket(flag_key: Any, salt: Any, bucket_key: Any) -> int:
    """Deterministic bucket in ``[0, 99999]`` for ``"{flagKey}:{salt}:{bucketKey}"``."""
    composite = f"{_template_str(flag_key)}:{_template_str(salt)}:{_template_str(bucket_key)}"
    return murmur3_32(composite, 0) % ROLLOUT_SCALE


# ---------------------------------------------------------------------------
# Semver (semver.ts)
# ---------------------------------------------------------------------------

_SEMVER_RE = re.compile(
    r"v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)"
    r"(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?",
    re.ASCII,
)
_NUMERIC_IDENTIFIER_RE = re.compile(r"0|[1-9]\d*", re.ASCII)


@dataclass(frozen=True)
class ParsedSemver:
    major: float
    minor: float
    patch: float
    prerelease: Tuple[Union[float, str], ...]


def parse_semver(raw: str) -> Optional[ParsedSemver]:
    """Strict ``major.minor.patch[-prerelease][+build]`` parser (optional leading ``v``)."""
    match = _SEMVER_RE.fullmatch(_js_trim(raw))
    if not match:
        return None
    pre_raw = match.group(4)
    prerelease: Tuple[Union[float, str], ...] = ()
    if pre_raw:
        prerelease = tuple(
            _to_double(int(part)) if _NUMERIC_IDENTIFIER_RE.fullmatch(part) else part for part in pre_raw.split(".")
        )
    return ParsedSemver(
        major=_to_double(int(match.group(1))),
        minor=_to_double(int(match.group(2))),
        patch=_to_double(int(match.group(3))),
        prerelease=prerelease,
    )


def compare_semver(a: ParsedSemver, b: ParsedSemver) -> int:
    """Returns -1, 0 or 1. Build metadata is ignored, per SemVer 2.0.0."""
    if a.major != b.major:
        return -1 if a.major < b.major else 1
    if a.minor != b.minor:
        return -1 if a.minor < b.minor else 1
    if a.patch != b.patch:
        return -1 if a.patch < b.patch else 1
    a_len = len(a.prerelease)
    b_len = len(b.prerelease)
    if a_len == 0 and b_len == 0:
        return 0
    if a_len == 0:
        return 1
    if b_len == 0:
        return -1
    for i in range(max(a_len, b_len)):
        if i >= a_len:
            return -1
        if i >= b_len:
            return 1
        ap = a.prerelease[i]
        bp = b.prerelease[i]
        a_num = isinstance(ap, float)
        b_num = isinstance(bp, float)
        if a_num == b_num and ap == bp:
            continue
        if isinstance(ap, float) and isinstance(bp, float):
            return -1 if ap < bp else 1
        if a_num != b_num:
            return -1 if a_num else 1
        return -1 if str(ap) < str(bp) else 1  # identifiers are ASCII, so code points equal UTF-16 order
    return 0


# ---------------------------------------------------------------------------
# Evaluation (evaluate.ts)
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class EvaluationDetail:
    """The result of one evaluation, matching the TypeScript ``EvaluationDetail``.

    ``reason`` is one of ``OFF``, ``TARGET_MATCH``, ``RULE_MATCH``, ``PREREQUISITE_FAILED``,
    ``FALLTHROUGH``, ``FLAG_NOT_FOUND``, ``TYPE_MISMATCH`` or ``ERROR``.
    """

    key: str
    value: Any
    variation: Optional[str]
    reason: str
    rule_id: Any = None
    bucket: Optional[int] = None
    flag_version: Any = 0
    error_code: Optional[str] = None

    def to_dict(self) -> Dict[str, Any]:
        """The JSON shape the TypeScript engine returns (camelCase, absent fields omitted)."""
        out: Dict[str, Any] = {
            "key": self.key,
            "value": self.value,
            "variation": self.variation,
            "reason": self.reason,
        }
        if self.rule_id is not None:
            out["ruleId"] = self.rule_id
        if self.bucket is not None:
            out["bucket"] = self.bucket
        if self.flag_version is not None:
            out["flagVersion"] = self.flag_version
        if self.error_code is not None:
            out["errorCode"] = self.error_code
        return out


def matches_flag_type(value: Any, expected: str) -> bool:
    if expected == "boolean":
        return isinstance(value, bool)
    if expected == "string":
        return isinstance(value, str)
    if expected == "number":
        return _is_number(value) and math.isfinite(_to_double(value))
    if expected == "json":
        return value is not UNDEFINED
    return False


def infer_value_type(value: Any) -> str:
    if isinstance(value, bool):
        return "boolean"
    if isinstance(value, str):
        return "string"
    if _is_number(value):
        return "number"
    return "json"


def _context_get(context: Any, name: str) -> Any:
    return _prop(context, name)


def _context_kind(context: Any) -> Any:
    kind = _context_get(context, "kind")
    return "user" if kind is None or kind is UNDEFINED else kind


def _get_context_attribute(context: Any, attribute: Any) -> Any:
    if _strict_equal(attribute, "key"):
        return _context_get(context, "key")
    if _strict_equal(attribute, "kind"):
        return _context_kind(context)
    attrs = _context_get(context, "attributes")
    if not _truthy(attrs):
        return UNDEFINED
    if not isinstance(attrs, dict):
        return UNDEFINED
    name = attribute if isinstance(attribute, str) else _template_str(attribute)
    if name in attrs:
        return attrs[name]
    if not isinstance(attribute, str):
        raise _JsTypeError("attribute.includes is not a function")
    if "." in attribute:
        cursor: Any = attrs
        for part in attribute.split("."):
            if not _is_plain_object(cursor) or part not in cursor:
                return UNDEFINED
            cursor = cursor[part]
        return cursor
    return UNDEFINED


def _json_equal(a: Any, b: Any) -> bool:
    if _strict_equal(a, b):
        return True
    if _js_typeof(a) != _js_typeof(b) or a is None or b is None:
        return False
    if isinstance(a, (list, tuple)) and isinstance(b, (list, tuple)):
        return len(a) == len(b) and all(_json_equal(x, y) for x, y in zip(a, b))
    if _is_plain_object(a) and _is_plain_object(b):
        if len(a) != len(b):
            return False
        return all(k in b and _json_equal(a[k], b[k]) for k in js_object_keys(a))
    return False


def _as_number(value: Any) -> Optional[float]:
    if _is_number(value):
        d = _to_double(value)
        if math.isfinite(d):
            return d
    return None


def matches_target_list(target_list: Any, context: Any) -> bool:
    """Plain entries match any kind with that key; ``"kind:key"`` entries match only that kind."""
    if not isinstance(target_list, (list, tuple)) or len(target_list) == 0:
        return False
    key = _context_get(context, "key")
    if any(_strict_equal(entry, key) for entry in target_list):
        return True
    qualified = f"{_template_str(_context_kind(context))}:{_template_str(key)}"
    return any(isinstance(entry, str) and entry == qualified for entry in target_list)


def _every_clause(clauses: Any, context: Any, segments: Any, visited: Set[Any]) -> bool:
    for clause in _iterate(clauses):
        if not _evaluate_clause(clause, context, segments, visited):
            return False
    return True


def _evaluate_segment(segment: Any, context: Any, segments: Any, visited: Set[Any]) -> bool:
    seg_key = _hashable(_prop(segment, "key"))
    if seg_key in visited:
        return False
    if matches_target_list(_prop(segment, "excludedKeys"), context):
        return False
    if matches_target_list(_prop(segment, "includedKeys"), context):
        return True
    visited.add(seg_key)
    try:
        for rule in _iterate(_prop(segment, "rules")):
            clauses = _prop(rule, "clauses")
            if _prop(clauses, "length") > 0 and _every_clause(clauses, context, segments, visited):
                return True
        return False
    finally:
        visited.discard(seg_key)


def _hashable(value: Any) -> Any:
    if isinstance(value, (dict, list)):
        return ("__object__", id(value))
    if _is_number(value):
        return ("__number__", _to_double(value))
    return value


def _some(values: Any, predicate: Any) -> bool:
    for v in _iterate(values):
        if predicate(v):
            return True
    return False


def _evaluate_clause_raw(clause: Any, context: Any, segments: Any, visited: Set[Any]) -> bool:
    operator = _prop(clause, "operator")
    values = _prop(clause, "values")

    if operator == "segment_match" or operator == "not_segment_match":

        def seg_matches(v: Any) -> bool:
            if not isinstance(v, str):
                return False
            seg = _lookup(segments, v)
            if not _truthy(seg):
                return False
            return _evaluate_segment(seg, context, segments, visited)

        matched = _some(values, seg_matches)
        return matched if operator == "segment_match" else not matched

    actual = _get_context_attribute(context, _prop(clause, "attribute"))

    if operator == "exists":
        return actual is not UNDEFINED and actual is not None

    if actual is UNDEFINED:
        return False

    if operator in ("eq", "in"):
        return _some(values, lambda t: _json_equal(actual, t))
    if operator in ("neq", "not_in"):
        return not _some(values, lambda t: _json_equal(actual, t))
    if operator == "contains":
        if isinstance(actual, str):
            return _some(values, lambda v: isinstance(v, str) and v in actual)
        if isinstance(actual, (list, tuple)):
            return _some(values, lambda v: any(_json_equal(item, v) for item in actual))
        return False
    if operator == "starts_with":
        if not isinstance(actual, str):
            return False
        return _some(values, lambda v: isinstance(v, str) and actual.startswith(v))
    if operator == "ends_with":
        if not isinstance(actual, str):
            return False
        return _some(values, lambda v: isinstance(v, str) and actual.endswith(v))
    if operator in ("gt", "gte", "lt", "lte"):
        num = _as_number(actual)
        if num is None:
            return False

        def compare(v: Any) -> bool:
            target = _as_number(v)
            if target is None:
                return False
            if operator == "gt":
                return num > target
            if operator == "gte":
                return num >= target
            if operator == "lt":
                return num < target
            return num <= target

        return _some(values, compare)
    if operator in ("semver_eq", "semver_gt", "semver_gte", "semver_lt", "semver_lte"):
        if not isinstance(actual, str):
            return False
        actual_sv = parse_semver(actual)
        if actual_sv is None:
            return False

        def compare_sv(v: Any) -> bool:
            if not isinstance(v, str):
                return False
            target_sv = parse_semver(v)
            if target_sv is None:
                return False
            cmp = compare_semver(actual_sv, target_sv)
            if operator == "semver_eq":
                return cmp == 0
            if operator == "semver_gt":
                return cmp > 0
            if operator == "semver_gte":
                return cmp >= 0
            if operator == "semver_lt":
                return cmp < 0
            return cmp <= 0

        return _some(values, compare_sv)
    # Unknown operator: the TypeScript switch falls through and returns undefined (falsy).
    return False


def _evaluate_clause(clause: Any, context: Any, segments: Any, visited: Set[Any]) -> bool:
    result = _evaluate_clause_raw(clause, context, segments, visited)
    return (not result) if _truthy(_prop(clause, "negate")) else result


def _bucket_value(context: Any, attribute: Any) -> Any:
    """String to bucket by, or None when the context cannot be bucketed."""
    if _strict_equal(attribute, "key"):
        key = _context_get(context, "key")
        return None if key is None else key
    raw = _get_context_attribute(context, attribute)
    if isinstance(raw, str):
        return raw if len(raw) > 0 else None
    if isinstance(raw, bool):
        return "true" if raw else "false"
    if _is_number(raw):
        d = _to_double(raw)
        return js_number_to_string(d) if math.isfinite(d) else None
    return None


def _js_to_number(value: Any) -> float:
    if value is None:
        return 0.0
    if isinstance(value, bool):
        return 1.0 if value else 0.0
    if _is_number(value):
        return _to_double(value)
    if isinstance(value, str):
        text = _js_trim(value)
        if text == "":
            return 0.0
        try:
            if re.fullmatch(r"[+-]?(\d+\.?\d*([eE][+-]?\d+)?|\.\d+([eE][+-]?\d+)?|Infinity)", text, re.ASCII):
                return float(text.replace("Infinity", "inf"))
        except ValueError:
            pass
        return math.nan
    return math.nan


_BUCKET_BY_MISSING = object()


def _resolve_serve(flag: Any, serve: Any, context: Any) -> Any:
    """Returns ``(variation_key, bucket)``, ``_BUCKET_BY_MISSING`` or ``None``."""
    if _prop(serve, "kind") == "variation":
        return (_prop(serve, "variation"), None)
    weights = _prop(serve, "weights")
    if _prop(weights, "length") == 0:
        return None
    bucket_by = _prop(serve, "bucketBy")
    bucket_str = _bucket_value(context, bucket_by if _truthy(bucket_by) else "key")
    if bucket_str is None:
        return _BUCKET_BY_MISSING
    bucket = compute_bucket(_prop(flag, "key"), _prop(flag, "salt"), bucket_str)
    cumulative = 0.0
    weight_list = _iterate(weights)
    for w in weight_list:
        weight = _js_to_number(_prop(w, "weight"))
        cumulative += math.nan if math.isnan(weight) else max(0.0, weight)
        if bucket < cumulative:
            return (_prop(w, "variation"), bucket)
    last = weight_list[-1] if weight_list else UNDEFINED
    return (_prop(last, "variation"), bucket) if _truthy(last) else None


def _find_variation(flag: Any, variation_key: Any) -> Any:
    variations = _prop(flag, "variations")
    for v in _iterate(variations):
        if _strict_equal(_prop(v, "key"), variation_key):
            return v
    return UNDEFINED


class _Failed:
    __slots__ = ("error_code", "reason")

    def __init__(self, error_code: str, reason: str) -> None:
        self.error_code = error_code
        self.reason = reason


class _Served:
    __slots__ = ("variation", "reason", "rule_id", "bucket", "error_code")

    def __init__(
        self,
        variation: Any,
        reason: str,
        rule_id: Any = None,
        bucket: Optional[int] = None,
        error_code: Optional[str] = None,
    ) -> None:
        self.variation = variation
        self.reason = reason
        self.rule_id = rule_id
        self.bucket = bucket
        self.error_code = error_code


def _evaluate_compiled_flag(ruleset: Any, flag: Any, context: Any, visited_flags: Set[Any]) -> Union[_Served, _Failed]:
    flag_key = _hashable(_prop(flag, "key"))
    if flag_key in visited_flags:
        return _Failed("PREREQUISITE_CYCLE", "ERROR")
    visited_flags.add(flag_key)
    try:
        off_variation = _prop(flag, "offVariation")

        # 1. Kill switch
        if not _truthy(_prop(flag, "enabled")):
            off_var = _find_variation(flag, off_variation)
            if off_var is UNDEFINED:
                return _Failed("INVALID_OFF_VARIATION", "ERROR")
            return _Served(off_var, "OFF")

        # 2. Prerequisites
        flags = _prop(ruleset, "flags")
        for prereq in _iterate(_prop(flag, "prerequisites")):
            parent_flag = _lookup(flags, _prop(prereq, "flagKey"))
            if not _truthy(parent_flag):
                off_var = _find_variation(flag, off_variation)
                if off_var is UNDEFINED:
                    return _Failed("PREREQUISITE_MISSING", "ERROR")
                return _Served(off_var, "PREREQUISITE_FAILED")
            parent_res = _evaluate_compiled_flag(ruleset, parent_flag, context, visited_flags)
            if isinstance(parent_res, _Failed):
                if parent_res.error_code == "PREREQUISITE_CYCLE":
                    return parent_res
                off_var = _find_variation(flag, off_variation)
                if off_var is UNDEFINED:
                    return _Failed("PREREQUISITE_ERROR", "ERROR")
                return _Served(off_var, "PREREQUISITE_FAILED")
            if not _truthy(_prop(parent_flag, "enabled")) or not _strict_equal(
                _prop(parent_res.variation, "key"), _prop(prereq, "variation")
            ):
                off_var = _find_variation(flag, off_variation)
                if off_var is UNDEFINED:
                    return _Failed("INVALID_OFF_VARIATION", "ERROR")
                return _Served(off_var, "PREREQUISITE_FAILED")

        # 3. Explicit individual targets
        for variation_key, keys in _object_entries(_prop(flag, "targets")):
            if matches_target_list(keys, context):
                matched = _find_variation(flag, variation_key)
                if matched is not UNDEFINED:
                    return _Served(matched, "TARGET_MATCH")

        # 4. Ordered targeting rules
        segments = _prop(ruleset, "segments")
        visited_segments: Set[Any] = set()
        for rule in _iterate(_prop(flag, "rules")):
            clauses = _prop(rule, "clauses")
            if _prop(clauses, "length") > 0 and _every_clause(clauses, context, segments, visited_segments):
                resolved = _resolve_serve(flag, _prop(rule, "serve"), context)
                # A rollout rule whose bucketBy attribute is missing does not match.
                if isinstance(resolved, tuple):
                    matched = _find_variation(flag, resolved[0])
                    if matched is not UNDEFINED:
                        return _Served(matched, "RULE_MATCH", rule_id=_prop(rule, "id"), bucket=resolved[1])

        # 5. Default fallthrough
        fallthrough = _resolve_serve(flag, _prop(flag, "defaultServe"), context)
        if fallthrough is None:
            return _Failed("INVALID_DEFAULT_SERVE", "ERROR")
        if fallthrough is _BUCKET_BY_MISSING:
            off_var = _find_variation(flag, off_variation)
            if off_var is UNDEFINED:
                return _Failed("INVALID_OFF_VARIATION", "ERROR")
            return _Served(off_var, "FALLTHROUGH", error_code="BUCKET_BY_MISSING")
        default_var = _find_variation(flag, fallthrough[0])
        if default_var is UNDEFINED:
            return _Failed("INVALID_VARIATION", "ERROR")
        return _Served(default_var, "FALLTHROUGH", bucket=fallthrough[1])
    finally:
        visited_flags.discard(flag_key)


def _public(value: Any) -> Any:
    return None if value is UNDEFINED else value


def _version_of(flag: Any) -> Any:
    try:
        return _public(_prop(flag, "version"))
    except _JsTypeError:
        return None


def evaluate_flag(ruleset: Optional[Ruleset], flag_key: str, context: Context, default_value: Any) -> EvaluationDetail:
    """Evaluates one flag for a context. Never raises for a well-formed ruleset.

    Returns ``default_value`` with a reason and ``error_code`` when the ruleset is not
    loaded, the flag is missing or malformed, or its type differs from the default's.
    """
    if not isinstance(ruleset, dict) or ruleset.get("schema") != RULESET_SCHEMA:
        return EvaluationDetail(
            key=flag_key,
            value=default_value,
            variation=None,
            reason="ERROR",
            flag_version=0,
            error_code="RULESET_NOT_READY",
        )

    flag = _lookup(_prop(ruleset, "flags"), flag_key)
    if not _truthy(flag):
        return EvaluationDetail(
            key=flag_key,
            value=default_value,
            variation=None,
            reason="FLAG_NOT_FOUND",
            flag_version=0,
            error_code="FLAG_NOT_FOUND",
        )

    try:
        result = _evaluate_compiled_flag(ruleset, flag, context, set())
        if isinstance(result, _Failed):
            return EvaluationDetail(
                key=flag_key,
                value=default_value,
                variation=None,
                reason=result.reason,
                flag_version=_version_of(flag),
                error_code=result.error_code,
            )

        expected_type = infer_value_type(default_value)
        value = _prop(result.variation, "value")
        if expected_type == "json":
            type_matches = _prop(flag, "valueType") == "json"
        else:
            type_matches = matches_flag_type(value, expected_type)
        if not type_matches:
            return EvaluationDetail(
                key=flag_key,
                value=default_value,
                variation=None,
                reason="TYPE_MISMATCH",
                flag_version=_version_of(flag),
                error_code="TYPE_MISMATCH",
            )

        variation_key = _prop(result.variation, "key")
        return EvaluationDetail(
            key=flag_key,
            value=_public(value),
            variation=_public(variation_key),
            reason=result.reason,
            rule_id=result.rule_id if _truthy(result.rule_id) else None,
            bucket=result.bucket,
            flag_version=_version_of(flag),
            error_code=result.error_code if result.error_code else None,
        )
    except (_JsTypeError, TypeError, AttributeError, KeyError, IndexError, ValueError, RecursionError):
        return EvaluationDetail(
            key=flag_key,
            value=default_value,
            variation=None,
            reason="ERROR",
            flag_version=_version_of(flag),
            error_code="EVALUATION_FAILED",
        )


def evaluate_all(ruleset: Optional[Ruleset], context: Context) -> Dict[str, EvaluationDetail]:
    """Evaluates every flag, using each flag's off value (or first variation) as the default."""
    if not isinstance(ruleset, dict) or ruleset.get("schema") != RULESET_SCHEMA:
        return {}
    out: Dict[str, EvaluationDetail] = {}
    for key, flag in _object_entries(_prop(ruleset, "flags")):
        off_var = _find_variation(flag, _prop(flag, "offVariation"))
        fallback = _prop(off_var, "value") if off_var is not UNDEFINED else UNDEFINED
        if fallback is None or fallback is UNDEFINED:
            first = _prop(_prop(flag, "variations"), "0")
            fallback = _prop(first, "value") if first is not UNDEFINED and first is not None else UNDEFINED
        if fallback is UNDEFINED:
            fallback = None
        out[key] = evaluate_flag(ruleset, key, context, fallback)
    return out


# ---------------------------------------------------------------------------
# Canonical JSON and ETag (signing.ts)
# ---------------------------------------------------------------------------


def _normalize_surrogates(text: str) -> str:
    """Joins surrogate pairs written as two code points, as a JavaScript string would hold them."""
    try:
        text.encode("utf-8")
        return text
    except UnicodeEncodeError:
        return text.encode("utf-16-le", "surrogatepass").decode("utf-16-le", "surrogatepass")


def _quote_json_string(text: str) -> str:
    """``JSON.stringify`` for a string: short escapes, ``\\u00xx`` controls, lone surrogates escaped."""
    out = ['"']
    for ch in _normalize_surrogates(text):
        code = ord(ch)
        if ch == '"':
            out.append('\\"')
        elif ch == "\\":
            out.append("\\\\")
        elif code < 0x20:
            out.append(_SHORT_ESCAPES.get(ch) or "\\u%04x" % code)
        elif 0xD800 <= code <= 0xDFFF:
            out.append("\\u%04x" % code)
        else:
            out.append(ch)
    out.append('"')
    return "".join(out)


_SHORT_ESCAPES = {"\b": "\\b", "\t": "\\t", "\n": "\\n", "\f": "\\f", "\r": "\\r"}


def _utf16_sort_key(text: str) -> bytes:
    return text.encode("utf-16-be", "surrogatepass")


def canonical_json(value: Any) -> str:
    """Deterministic JSON with object keys sorted by UTF-16 code units, as ``canonicalJson``."""
    if value is None:
        return "null"
    if value is True:
        return "true"
    if value is False:
        return "false"
    if _is_number(value):
        d = _to_double(value)
        return js_number_to_string(d) if math.isfinite(d) else "null"
    if isinstance(value, str):
        return _quote_json_string(value)
    if isinstance(value, (list, tuple)):
        return "[" + ",".join(canonical_json(item) for item in value) + "]"
    if isinstance(value, dict):
        keys = sorted((k for k in value.keys() if value[k] is not UNDEFINED), key=_utf16_sort_key)
        return "{" + ",".join(_quote_json_string(k) + ":" + canonical_json(value[k]) for k in keys) + "}"
    raise TypeError(f"canonical_json cannot encode {type(value).__name__}")


def compute_ruleset_etag(ruleset: Ruleset) -> str:
    """Quoted strong ETag: ``"v{version}-{first 16 hex of sha256(canonical json)}"``."""
    digest = hashlib.sha256(_utf8(canonical_json(ruleset))).hexdigest()
    return f'"v{_template_str(ruleset.get("version", UNDEFINED))}-{digest[:16]}"'
