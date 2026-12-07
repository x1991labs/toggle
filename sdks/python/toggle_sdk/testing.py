"""A client for unit tests: the same API as ``Toggle``, fixed values, no network, no telemetry.

    from toggle_sdk.testing import TestClient

    toggle = TestClient(flags={"new-checkout": True, "rate-limit": 60})
    toggle.bool("new-checkout", False)  # True
    toggle.set_flag("new-checkout", False)
"""

from __future__ import annotations

import dataclasses
import threading
from typing import Any, Dict, Mapping, Optional

from .client import ContextLike, Toggle
from .engine import EvaluationDetail, infer_value_type

__all__ = ["TestClient"]

_DETAIL_FIELDS = {"reason", "rule_id", "bucket", "error_code"}


def _default_variation(value: Any) -> str:
    if isinstance(value, bool):
        return "on" if value else "off"
    return "value"


def _test_flag(key: str, value: Any, version: int, variation: Optional[str]) -> Dict[str, Any]:
    variation_key = variation or _default_variation(value)
    return {
        "key": key,
        "valueType": infer_value_type(value),
        "enabled": True,
        "offVariation": variation_key,
        "defaultServe": {"kind": "variation", "variation": variation_key},
        "variations": [{"key": variation_key, "value": value}],
        "targets": {},
        "rules": [],
        "prerequisites": [],
        "salt": f"test-{key}",
        "version": version,
        "clientSideAvailable": True,
    }


class TestClient(Toggle):
    """Serves fixed flag values to every context, synchronously.

    ``details`` pins fields of the evaluation detail per flag, for code that reads them:
    ``TestClient(flags={"checkout": "b"}, details={"checkout": {"variation": "b",
    "reason": "RULE_MATCH", "rule_id": "beta"}})``. Missing flags and defaults of the
    wrong type behave exactly as in production.
    """

    __test__ = False  # not a pytest test class

    def __init__(
        self,
        flags: Optional[Mapping[str, Any]] = None,
        *,
        details: Optional[Mapping[str, Mapping[str, Any]]] = None,
        context: ContextLike = None,
    ) -> None:
        self._values: Dict[str, Any] = dict(flags or {})
        self._details: Dict[str, Dict[str, Any]] = {k: dict(v) for k, v in (details or {}).items()}
        self._version = 1
        self._flag_versions: Dict[str, int] = {key: 1 for key in self._values}
        self._test_lock = threading.Lock()
        super().__init__(offline=True, telemetry=False, bootstrap=self._build(), context=context)
        self.start()

    def _build(self) -> Dict[str, Any]:
        flags = {
            key: _test_flag(key, value, self._flag_versions.get(key, 1), self._details.get(key, {}).get("variation"))
            for key, value in self._values.items()
        }
        return {
            "schema": "toggle.ruleset/v1",
            "projectKey": "test",
            "environmentKey": "test",
            "version": self._version,
            "generatedAt": "1970-01-01T00:00:00.000Z",
            "flags": flags,
            "segments": {},
        }

    def _publish(self) -> None:
        self._version += 1
        self.apply_bootstrap(self._build())

    def _with_detail(self, detail: EvaluationDetail) -> EvaluationDetail:
        pinned = self._details.get(detail.key)
        # Only override found flags whose type matched: a wrong default behaves like production.
        if not pinned or detail.variation is None:
            return detail
        return dataclasses.replace(detail, **{k: v for k, v in pinned.items() if k in _DETAIL_FIELDS})

    def detail(self, flag_key: str, default: Any, context: ContextLike = None) -> EvaluationDetail:
        return self._with_detail(super().detail(flag_key, default, context))

    def all_flags(self, context: ContextLike = None, *, record_exposure: bool = False) -> Dict[str, EvaluationDetail]:
        results = super().all_flags(context, record_exposure=record_exposure)
        return {key: self._with_detail(detail) for key, detail in results.items()}

    def set_flag(self, flag_key: str, value: Any, detail: Optional[Mapping[str, Any]] = None) -> None:
        """Changes one flag's value (and optionally its pinned detail)."""
        with self._test_lock:
            self._values[flag_key] = value
            if detail is not None:
                self._details[flag_key] = dict(detail)
            self._flag_versions[flag_key] = self._flag_versions.get(flag_key, 0) + 1
            self._publish()

    def set_flags(self, flags: Mapping[str, Any]) -> None:
        """Replaces several flag values at once."""
        with self._test_lock:
            for key, value in flags.items():
                self._values[key] = value
                self._flag_versions[key] = self._flag_versions.get(key, 0) + 1
            self._publish()

    def remove_flag(self, flag_key: str) -> None:
        """Removes a flag, so it evaluates to the caller's default with ``FLAG_NOT_FOUND``."""
        with self._test_lock:
            self._values.pop(flag_key, None)
            self._details.pop(flag_key, None)
            self._flag_versions.pop(flag_key, None)
            self._publish()
