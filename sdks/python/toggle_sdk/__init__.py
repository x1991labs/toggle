"""Toggle feature flags for Python: local evaluation, bit-for-bit identical to the TypeScript engine.

    from toggle_sdk import Toggle

    toggle = Toggle()  # reads TOGGLE_SDK_KEY
    toggle.wait_for_initialization()
    if toggle.bool("new-checkout", False, {"key": user.id, "attributes": {"plan": user.plan}}):
        ...
"""

import logging

from ._version import __version__
from .client import DEFAULT_BASE_URL, ReadyResult, Toggle, ToggleError
from .engine import EvaluationDetail, evaluate_all, evaluate_flag
from .signing import verify_ruleset

logging.getLogger("toggle_sdk").addHandler(logging.NullHandler())

__all__ = [
    "DEFAULT_BASE_URL",
    "EvaluationDetail",
    "ReadyResult",
    "Toggle",
    "ToggleError",
    "__version__",
    "evaluate_all",
    "evaluate_flag",
    "verify_ruleset",
]
