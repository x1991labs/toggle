"""The Toggle server client: downloads the ruleset, keeps it fresh, evaluates locally."""

from __future__ import annotations

import atexit
import builtins
import email.utils
import hashlib
import json as _json
import logging
import math
import os
import random
import threading
import time
import urllib.error
import urllib.request
import weakref
from dataclasses import dataclass
from typing import Any, Callable, Dict, List, Mapping, Optional, Tuple, Union

from . import _ed25519
from ._version import __version__
from .engine import RULESET_SCHEMA, EvaluationDetail, _truthy, _utf8, canonical_json, evaluate_all, evaluate_flag
from .signing import base64url_decode, parse_signature_header

__all__ = ["DEFAULT_BASE_URL", "ReadyResult", "Toggle", "ToggleError"]

logger = logging.getLogger("toggle_sdk")

DEFAULT_BASE_URL = "https://toggle.x1991labs.com"
SDK_KEY_ENV = "TOGGLE_SDK_KEY"

TELEMETRY_MAX_BATCH = 500
_TELEMETRY_MAX_COUNT = 10_000_000
_TELEMETRY_MAX_KEYS = 5_000
_INITIAL_FETCH_RETRIES = 3
_BACKOFF_BASE = 1.0
_INITIAL_BACKOFF_CAP = 30.0
_POLL_BACKOFF_CAP = 300.0
_RETRY_AFTER_CAP = 3600.0

ContextLike = Union[Mapping[str, Any], str, None]


class ToggleError(Exception):
    """An error from the client. ``code`` is machine-readable, ``status`` the HTTP status if any.

    Codes: ``UNAUTHORIZED``, ``HTTP_ERROR``, ``NETWORK_ERROR``, ``INVALID_RULESET``,
    ``SIGNATURE_INVALID``, ``SIGNING_KEY_INVALID``, ``NOT_CONFIGURED``, ``TIMEOUT``,
    ``CLOSED``, ``TELEMETRY_REJECTED``.
    """

    def __init__(self, code: str, message: str, status: Optional[int] = None) -> None:
        super().__init__(message)
        self.code = code
        self.status = status

    def __repr__(self) -> str:
        return f"ToggleError({self.code!r}, {str(self)!r})"


@dataclass(frozen=True)
class ReadyResult:
    """``status`` is ``"ready"``, ``"timeout"`` or ``"error"``."""

    status: str
    error: Optional[ToggleError] = None


def _backoff_delay(base: float, attempt: int, cap: float) -> float:
    """Exponential backoff with equal jitter: between half and all of the step."""
    step = min(cap, base * float(2 ** max(0, attempt)))
    return step / 2 + random.random() * (step / 2)


def _parse_retry_after(value: Optional[str]) -> Optional[float]:
    if not value:
        return None
    text = value.strip()
    seconds: Optional[float] = None
    if text.isdigit() and text.isascii():
        seconds = float(int(text))
    else:
        try:
            when = email.utils.parsedate_to_datetime(text)
            seconds = max(0.0, float(when.timestamp()) - time.time())
        except (TypeError, ValueError, IndexError, OverflowError):
            return None
    return min(seconds, _RETRY_AFTER_CAP)


def _is_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _is_ruleset(value: Any) -> bool:
    return (
        isinstance(value, dict)
        and value.get("schema") == RULESET_SCHEMA
        and _is_number(value.get("version"))
        and isinstance(value.get("environmentKey"), str)
        and isinstance(value.get("flags"), (dict, list))
    )


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """Never follow redirects: they would carry the SDK key to another URL."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):  # type: ignore[no-untyped-def]
        return None


_live_clients: "weakref.WeakSet[Toggle]" = weakref.WeakSet()


class Toggle:
    """Evaluates Toggle flags locally from a ruleset it downloads and keeps fresh.

    The client starts on first use (an evaluation, ``ready()``, ``wait_for_initialization()``
    or ``start()``): it fetches the ruleset, then polls on a background daemon thread with
    ``If-None-Match``. Evaluation never raises and never touches the network; until a
    ruleset loads, every flag returns your default. All methods are thread-safe.

    ``sdk_key`` defaults to the ``TOGGLE_SDK_KEY`` environment variable.
    """

    def __init__(
        self,
        sdk_key: Optional[str] = None,
        base_url: str = DEFAULT_BASE_URL,
        *,
        context: ContextLike = None,
        bootstrap: Optional[Union[Mapping[str, Any], str, bytes]] = None,
        offline: bool = False,
        refresh_interval: float = 30.0,
        telemetry: Optional[bool] = None,
        telemetry_flush_interval: float = 15.0,
        signing_public_key: Optional[str] = None,
        on_error: Optional[Callable[[ToggleError], None]] = None,
        request_timeout: float = 10.0,
    ) -> None:
        if sdk_key is None and not offline:
            sdk_key = os.environ.get(SDK_KEY_ENV)
        self._sdk_key = (sdk_key or "").strip()
        self._base_url = (base_url or DEFAULT_BASE_URL).rstrip("/")
        self._offline = bool(offline)
        self._refresh_interval = max(0.0, float(refresh_interval))
        self._telemetry_enabled = (
            not self._offline and bool(self._sdk_key) and (telemetry if telemetry is not None else True)
        )
        self._telemetry_flush_interval = max(0.0, float(telemetry_flush_interval))
        self._on_error = on_error
        self._request_timeout = float(request_timeout)
        self._default_context: Dict[str, Any] = _normalize_context(context) or {"key": "anonymous"}
        self._opener = urllib.request.build_opener(_NoRedirect())

        self._ruleset: Optional[Dict[str, Any]] = None
        self._etag: Optional[str] = None
        self._closed = False
        self._fatal = False
        self._started = False
        self._network_loaded = False
        self._poll_failures = 0
        self._ready_state = "pending"
        self._ready_error: Optional[ToggleError] = None
        self._telemetry_counts: Dict[Tuple[str, str], int] = {}
        self._telemetry_reject_reported = False
        self._thread: Optional[threading.Thread] = None
        self._init_sync()

        # Signature verification
        self._signing_key: Optional[bytes] = None
        self._signing_key_id: Optional[str] = None
        self._verifier_error: Optional[ToggleError] = None
        key_text = (signing_public_key or "").strip()
        self._verify = bool(key_text)
        if key_text:
            raw = base64url_decode(key_text)
            if raw is None or len(raw) != 32:
                self._verifier_error = ToggleError(
                    "SIGNING_KEY_INVALID",
                    "signing_public_key is not a base64url Ed25519 public key (32 bytes). "
                    "Copy it from the Environments page or GET /api/v1/sdk/verify.",
                )
            else:
                self._signing_key = raw
                self._signing_key_id = "ed25519-" + hashlib.sha256(raw).hexdigest()[:16]

        if bootstrap is not None:
            if isinstance(bootstrap, (str, bytes)):
                bootstrap = _json.loads(bootstrap)
            self._apply_ruleset(bootstrap, "bootstrap")
        _live_clients.add(self)

    def _init_sync(self) -> None:
        self._lock = threading.RLock()
        self._ready_cond = threading.Condition(self._lock)
        self._fetch_lock = threading.Lock()
        self._flush_lock = threading.Lock()
        self._telemetry_lock = threading.Lock()
        self._stop = threading.Event()
        self._pid = os.getpid()

    # ------------------------------------------------------------------
    # Lifecycle
    # ------------------------------------------------------------------

    def start(self) -> None:
        """Starts fetching and polling. Called for you on first use; safe to call again."""
        with self._lock:
            if self._started or self._closed:
                return
            self._started = True
        if self._verifier_error:
            self._report(self._verifier_error)
        if self._offline:
            with self._lock:
                if self._ruleset is not None:
                    self._settle_ready("ready")
                else:
                    self._settle_ready(
                        "error", ToggleError("NOT_CONFIGURED", "Offline mode needs a bootstrap ruleset.")
                    )
            return
        if not self._sdk_key:
            with self._lock:
                if self._ruleset is not None:
                    self._settle_ready("ready")
                else:
                    self._settle_ready(
                        "error",
                        ToggleError(
                            "NOT_CONFIGURED",
                            f"No SDK key. Set the {SDK_KEY_ENV} environment variable or pass sdk_key, "
                            "or pass a bootstrap ruleset.",
                        ),
                    )
            return
        thread = threading.Thread(target=self._run, name="toggle-sdk", daemon=True)
        self._thread = thread
        thread.start()

    def ready(self, timeout: Optional[float] = 5.0) -> ReadyResult:
        """Starts the client and waits for the first ruleset, an error, or ``timeout`` seconds
        (``None`` waits indefinitely). Never raises."""
        self._ensure_started()
        with self._ready_cond:
            self._ready_cond.wait_for(lambda: self._ready_state != "pending", timeout)
            if self._ready_state == "ready":
                return ReadyResult("ready")
            if self._ready_state == "error":
                return ReadyResult("error", self._ready_error)
            if self._ruleset is not None:
                return ReadyResult("ready")
            return ReadyResult(
                "timeout", ToggleError("TIMEOUT", f"Toggle did not load a ruleset within {timeout} seconds")
            )

    def wait_for_initialization(self, timeout: Optional[float] = 5.0) -> None:
        """Like ``ready()``, but raises ``ToggleError`` unless the client is ready."""
        result = self.ready(timeout)
        if result.status != "ready":
            raise result.error or ToggleError("TIMEOUT", "Toggle client did not initialize")

    def is_ready(self) -> bool:
        """True once a ruleset is loaded (from the network or ``bootstrap``)."""
        return self._ruleset is not None

    def close(self) -> None:
        """Stops the background thread and sends buffered telemetry. Safe to call twice."""
        with self._lock:
            if self._closed:
                return
            self._closed = True
            if self._ready_state == "pending":
                self._settle_ready("error", ToggleError("CLOSED", "Toggle client was closed before it was ready"))
        self._stop.set()
        self.flush_telemetry()
        thread = self._thread
        if thread is not None and thread is not threading.current_thread():
            thread.join(timeout=1.0)
        _live_clients.discard(self)

    def __enter__(self) -> "Toggle":
        self.start()
        return self

    def __exit__(self, *exc: Any) -> None:
        self.close()

    def _ensure_started(self) -> None:
        if self._pid != os.getpid():
            _reset_after_fork(self)
        if not self._started:
            self.start()

    # ------------------------------------------------------------------
    # Evaluation
    # ------------------------------------------------------------------

    def detail(self, flag_key: str, default: Any, context: ContextLike = None) -> EvaluationDetail:
        """Evaluates a flag and returns the value with its variation, reason and error code."""
        self._ensure_started()
        ctx = _normalize_context(context) or self._default_context
        detail = evaluate_flag(self._ruleset, flag_key, ctx, default)
        self._record(detail)
        return detail

    def bool(self, flag_key: str, default: bool, context: ContextLike = None) -> bool:
        """A boolean flag's value, or ``default``."""
        return self.detail(flag_key, default, context).value  # type: ignore[no-any-return]

    def string(self, flag_key: str, default: str, context: ContextLike = None) -> str:
        """A string flag's value, or ``default``."""
        return self.detail(flag_key, default, context).value  # type: ignore[no-any-return]

    def number(self, flag_key: str, default: Union[int, float], context: ContextLike = None) -> Union[int, float]:
        """A number flag's value, or ``default``."""
        return self.detail(flag_key, default, context).value  # type: ignore[no-any-return]

    def json(self, flag_key: str, default: Any, context: ContextLike = None) -> Any:
        """A JSON flag's value (dict, list or None), or ``default``."""
        return self.detail(flag_key, default, context).value

    def all_flags(self, context: ContextLike = None, *, record_exposure: builtins.bool = False) -> Dict[str, EvaluationDetail]:
        """Evaluates every flag. Counted in telemetry only with ``record_exposure=True``."""
        self._ensure_started()
        ctx = _normalize_context(context) or self._default_context
        results = evaluate_all(self._ruleset, ctx)
        if record_exposure:
            for detail in results.values():
                self._record(detail)
        return results

    @property
    def ruleset(self) -> Optional[Dict[str, Any]]:
        """The ruleset in use (treat it as read-only), or None."""
        return self._ruleset

    @property
    def etag(self) -> Optional[str]:
        return self._etag

    def apply_bootstrap(self, ruleset: Mapping[str, Any]) -> builtins.bool:
        """Applies a trusted ruleset if it is newer than the current one. True if applied."""
        if not _is_ruleset(ruleset):
            return False
        current = self._ruleset
        if current is not None and ruleset["version"] <= current["version"]:
            return False
        self._apply_ruleset(ruleset, "bootstrap")
        return self._ruleset is ruleset

    def refresh(self) -> builtins.bool:
        """Fetches the ruleset now (conditional on the ETag). True if it changed."""
        if self._closed or self._fatal or self._offline:
            return False
        return self._fetch_ruleset()[0] == "updated"

    # ------------------------------------------------------------------
    # Ruleset path: bootstrap and poll
    # ------------------------------------------------------------------

    def _settle_ready(self, status: str, error: Optional[ToggleError] = None) -> None:
        with self._ready_cond:
            if status == "ready":
                first = self._ready_state != "ready"
                self._ready_state = "ready"
                self._ready_error = None
                if first and self._ruleset is not None:
                    logger.info("[toggle] ready with ruleset v%s", self._ruleset.get("version"))
            else:
                if self._ready_state == "ready":
                    return
                self._ready_state = "error"
                self._ready_error = error
            self._ready_cond.notify_all()

    def _verify_incoming(
        self, ruleset: Mapping[str, Any], source: str, signature: Optional[str], key_id: Optional[str]
    ) -> Optional[ToggleError]:
        if self._verifier_error:
            return self._verifier_error
        if not signature:
            return ToggleError("SIGNATURE_INVALID", f"Ruleset signature missing ({source}); rejected it.")
        assert self._signing_key is not None
        ok = False
        try:
            parsed = parse_signature_header(signature)
            sig = base64url_decode(parsed[1] if parsed else signature)
            if sig is not None and len(sig) == 64:
                ok = _ed25519.verify(self._signing_key, _utf8(canonical_json(ruleset)), sig)
        except Exception:
            ok = False
        if ok:
            return None
        if key_id and self._signing_key_id and key_id != self._signing_key_id:
            return ToggleError(
                "SIGNATURE_INVALID",
                f"Ruleset was signed with key {key_id}, but signing_public_key is key {self._signing_key_id}. "
                "The environment's signing key was probably rotated: update signing_public_key from the "
                "Environments page.",
            )
        return ToggleError("SIGNATURE_INVALID", f"Ruleset signature verification failed ({source}); rejected it.")

    def _apply_ruleset(
        self,
        ruleset: Any,
        source: str,
        etag: Optional[str] = None,
        signature: Optional[str] = None,
        key_id: Optional[str] = None,
    ) -> Union[str, ToggleError]:
        """Returns ``"applied"``, ``"unchanged"``, ``"stale"`` or the rejection error."""
        if not _is_ruleset(ruleset):
            return ToggleError("INVALID_RULESET", f"Invalid ruleset from {source}")
        # Bootstrap rulesets come from the application's own code and are trusted.
        if self._verify and source != "bootstrap":
            error = self._verify_incoming(ruleset, source, signature, key_id)
            if error is not None:
                return error
        with self._lock:
            if self._closed and source != "bootstrap":
                return "unchanged"
            current = self._ruleset
            if current is not None and ruleset["version"] < current["version"]:
                return "stale"
            newer = current is None or ruleset["version"] > current["version"]
            changed = newer or (
                source == "poll" and current is not None and ruleset.get("generatedAt") != current.get("generatedAt")
            )
            if source == "poll":
                self._etag = etag
            if changed:
                self._ruleset = ruleset
            if source == "bootstrap" and self._ruleset is not None:
                self._settle_ready("ready")
        if changed:
            logger.info("[toggle] applied ruleset v%s from %s", ruleset["version"], source)
            return "applied"
        return "unchanged"

    def _request(
        self, method: str, path: str, headers: Dict[str, str], body: Optional[bytes] = None
    ) -> Tuple[int, Any, bytes]:
        request = urllib.request.Request(self._base_url + path, data=body, method=method)
        request.add_header("Authorization", f"Bearer {self._sdk_key}")
        request.add_header("User-Agent", f"toggle-sdk-python/{__version__}")
        for name, value in headers.items():
            request.add_header(name, value)
        try:
            with self._opener.open(request, timeout=self._request_timeout) as response:
                return response.status, response.headers, response.read()
        except urllib.error.HTTPError as err:
            try:
                payload = err.read()
            except Exception:
                payload = b""
            finally:
                err.close()
            return err.code, err.headers, payload

    def _do_fetch(self) -> Tuple[str, Optional[ToggleError], Optional[float]]:
        """One conditional fetch: ``(kind, error, retry_after)``, kind in updated/unchanged/fatal/failed."""
        if self._offline:
            return ("unchanged", None, None)
        if not self._sdk_key:
            return (
                "failed",
                ToggleError("NOT_CONFIGURED", f"No SDK key. Set the {SDK_KEY_ENV} environment variable."),
                None,
            )
        headers = {"Accept": "application/json"}
        etag = self._etag
        if etag:
            headers["If-None-Match"] = etag
        try:
            status, response_headers, body = self._request("GET", "/api/v1/sdk/ruleset", headers)
        except Exception as err:  # URLError, timeouts, connection resets
            reason = getattr(err, "reason", err)
            return ("failed", ToggleError("NETWORK_ERROR", f"Ruleset fetch failed: {reason}"), None)

        if status == 304:
            return ("unchanged", None, None)
        if status in (401, 403):
            return ("fatal", self._auth_error(status), None)
        if not 200 <= status < 300:
            retry_after = (
                _parse_retry_after(response_headers.get("Retry-After")) if status in (429, 503) else None
            )
            return (
                "failed",
                ToggleError("HTTP_ERROR", f"Ruleset fetch failed with HTTP {status}", status),
                retry_after,
            )
        try:
            payload = _json.loads(body.decode("utf-8", "replace").lstrip("﻿"))
        except ValueError:
            return ("failed", ToggleError("INVALID_RULESET", "Ruleset response was not valid JSON"), None)
        result = self._apply_ruleset(
            payload,
            "poll",
            etag=response_headers.get("ETag"),
            signature=response_headers.get("X-Toggle-Signature"),
            key_id=response_headers.get("X-Toggle-Key-Id"),
        )
        if isinstance(result, ToggleError):
            return ("failed", result, None)
        return ("updated" if result == "applied" else "unchanged", None, None)

    def _fetch_ruleset(self) -> Tuple[str, Optional[ToggleError], Optional[float]]:
        with self._fetch_lock:
            try:
                kind, error, retry_after = self._do_fetch()
            except Exception as err:  # never let the poller die
                kind, error, retry_after = ("failed", ToggleError("NETWORK_ERROR", str(err)), None)
        if kind == "fatal":
            assert error is not None
            self._handle_fatal(error)
        elif kind == "failed":
            assert error is not None
            self._report(error)
        else:
            with self._lock:
                self._network_loaded = True
                if self._ruleset is not None:
                    self._settle_ready("ready")
        return kind, error, retry_after

    def _auth_error(self, status: int) -> ToggleError:
        return ToggleError(
            "UNAUTHORIZED",
            f"SDK key rejected ({status}) by {self._base_url}. Check the {SDK_KEY_ENV} environment variable "
            "(it must be a server key, tgl_srv_...). Network activity has stopped; create a new client "
            "after fixing the key.",
            status,
        )

    def _handle_fatal(self, error: ToggleError) -> None:
        with self._lock:
            if self._fatal:
                return
            self._fatal = True
        self._stop.set()
        self._report(error)
        self._settle_ready("error", error)

    def _failure_delay(self, failures: int, retry_after: Optional[float]) -> float:
        if self._ruleset is not None and self._network_loaded and self._refresh_interval > 0:
            delay = _backoff_delay(
                self._refresh_interval, failures - 1, max(self._refresh_interval, _POLL_BACKOFF_CAP)
            )
        else:
            delay = _backoff_delay(_BACKOFF_BASE, failures - 1, _INITIAL_BACKOFF_CAP)
        return max(retry_after, delay) if retry_after is not None else delay

    def _poll_tick(self) -> Optional[float]:
        """Fetches once; returns seconds until the next poll, or None to stop polling."""
        kind, error, retry_after = self._fetch_ruleset()
        if self._closed or self._fatal or kind == "fatal":
            return None
        if kind == "failed":
            self._poll_failures += 1
            with self._lock:
                if self._ready_state == "pending":
                    if self._ruleset is not None:
                        self._settle_ready("ready")
                    elif self._poll_failures > _INITIAL_FETCH_RETRIES:
                        self._settle_ready("error", error)
            keep_trying = self._refresh_interval > 0 or (
                not self._network_loaded and self._poll_failures <= _INITIAL_FETCH_RETRIES
            )
            return self._failure_delay(self._poll_failures, retry_after) if keep_trying else None
        self._poll_failures = 0
        return self._refresh_interval if self._refresh_interval > 0 else None

    def _run(self) -> None:
        stop = self._stop
        next_poll: float = time.monotonic()
        flush_every = self._telemetry_flush_interval if self._telemetry_enabled else 0.0
        next_flush = time.monotonic() + flush_every if flush_every > 0 else math.inf
        while not stop.is_set() and not self._closed and not self._fatal:
            now = time.monotonic()
            if now >= next_poll:
                delay = self._poll_tick()
                next_poll = time.monotonic() + delay if delay is not None else math.inf
            if self._fatal or self._closed:
                break
            now = time.monotonic()
            if now >= next_flush:
                self.flush_telemetry()
                next_flush = time.monotonic() + flush_every
            wake = min(next_poll, next_flush)
            if wake == math.inf:
                stop.wait()
            else:
                stop.wait(max(0.0, wake - time.monotonic()))

    # ------------------------------------------------------------------
    # Telemetry: counts of (flag key, variation key) only
    # ------------------------------------------------------------------

    def _add_count(self, key: Tuple[str, str], count: int) -> None:
        existing = self._telemetry_counts.get(key)
        if existing is None and len(self._telemetry_counts) >= _TELEMETRY_MAX_KEYS:
            return
        self._telemetry_counts[key] = min(_TELEMETRY_MAX_COUNT, (existing or 0) + count)

    def _record(self, detail: EvaluationDetail) -> None:
        if not self._telemetry_enabled or not _truthy(detail.variation) or self._fatal or self._closed:
            return
        with self._telemetry_lock:
            self._add_count((str(detail.key), str(detail.variation)), 1)

    def _send_telemetry_batch(self, batch: Dict[str, Any]) -> str:
        """Returns ``"ok"``, ``"drop"`` or ``"retry"``."""
        body = _json.dumps(batch, separators=(",", ":")).encode("utf-8")
        try:
            status, _, _ = self._request(
                "POST", "/api/v1/sdk/telemetry", {"Content-Type": "application/json"}, body
            )
        except Exception as err:
            self._report(ToggleError("NETWORK_ERROR", f"Telemetry flush failed: {getattr(err, 'reason', err)}"))
            return "retry"
        if 200 <= status < 300:
            return "ok"
        if status == 429 or status >= 500:
            self._report(ToggleError("HTTP_ERROR", f"Telemetry flush failed with HTTP {status}", status))
            return "retry"
        if not self._telemetry_reject_reported:
            self._telemetry_reject_reported = True
            self._report(
                ToggleError("TELEMETRY_REJECTED", f"Telemetry batch rejected with HTTP {status}; dropping it.", status)
            )
        return "drop"

    def flush_telemetry(self) -> None:
        """Sends buffered evaluation counts now, in batches of at most 500 entries."""
        ruleset = self._ruleset
        if not self._telemetry_enabled or ruleset is None or self._fatal:
            return
        with self._flush_lock:
            with self._telemetry_lock:
                if not self._telemetry_counts:
                    return
                snapshot = list(self._telemetry_counts.items())
                self._telemetry_counts.clear()
            for i in range(0, len(snapshot), TELEMETRY_MAX_BATCH):
                chunk = snapshot[i : i + TELEMETRY_MAX_BATCH]
                batch = {
                    "environmentKey": ruleset["environmentKey"],
                    "rulesetVersion": ruleset["version"],
                    "counts": [
                        {"flagKey": flag_key, "variationKey": variation_key, "count": count}
                        for (flag_key, variation_key), count in chunk
                    ],
                }
                if self._send_telemetry_batch(batch) == "retry":
                    # Put back this batch and everything not sent yet; try again next flush.
                    with self._telemetry_lock:
                        for key, count in snapshot[i:]:
                            self._add_count(key, count)
                    return

    # ------------------------------------------------------------------

    def _report(self, error: ToggleError) -> None:
        logger.warning("[toggle] %s", error)
        if self._on_error is None:
            return
        try:
            self._on_error(error)
        except Exception:
            logger.exception("[toggle] on_error raised")


def _normalize_context(context: ContextLike) -> Optional[Dict[str, Any]]:
    if context is None:
        return None
    if isinstance(context, str):
        return {"key": context}
    if isinstance(context, dict):
        return context
    return dict(context)


def _reset_after_fork(client: Toggle) -> None:
    """In a forked child the parent's thread and locks are gone: start over lazily."""
    client._init_sync()
    client._started = False
    client._thread = None
    client._telemetry_counts = {}


def _after_fork_in_child() -> None:
    for client in list(_live_clients):
        _reset_after_fork(client)


def _close_all_at_exit() -> None:
    for client in list(_live_clients):
        try:
            client.close()
        except Exception:
            pass


if hasattr(os, "register_at_fork"):
    os.register_at_fork(after_in_child=_after_fork_in_child)
atexit.register(_close_all_at_exit)
