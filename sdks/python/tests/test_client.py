"""Client behaviour against a local fake Toggle server (http.server on 127.0.0.1)."""

from __future__ import annotations

import copy
import json
import os
import threading
import time
import unittest
import warnings
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, List, Optional
from unittest import mock

import toggle_sdk.client as client_module
from toggle_sdk import Toggle, ToggleError, _ed25519
from toggle_sdk.engine import canonical_json, compute_ruleset_etag
from toggle_sdk.signing import base64url_decode, base64url_encode
from toggle_sdk.testing import TestClient

VECTORS = json.loads((Path(__file__).parent / "vectors.json").read_text(encoding="utf-8"))
SEED = base64url_decode(VECTORS["ed25519"]["testOnlyPrivateKeyPkcs8"])[-32:]  # type: ignore[index]
PUBLIC_KEY = VECTORS["ed25519"]["publicKey"]
KEY_ID = VECTORS["ed25519"]["keyId"]
SDK_KEY = "tgl_srv_test_key"


def make_ruleset(version: int = 1, value: bool = True) -> Dict[str, Any]:
    return {
        "schema": "toggle.ruleset/v1",
        "projectKey": "default",
        "environmentKey": "development",
        "version": version,
        "generatedAt": f"2026-12-06T00:00:{version:02d}.000Z",
        "flags": {
            "new-onboarding": {
                "key": "new-onboarding",
                "valueType": "boolean",
                "enabled": True,
                "offVariation": "off",
                "defaultServe": {"kind": "variation", "variation": "on" if value else "off"},
                "variations": [{"key": "on", "value": True}, {"key": "off", "value": False}],
                "targets": {"on": ["vip"]},
                "rules": [],
                "prerequisites": [],
                "salt": "s",
                "version": version,
                "clientSideAvailable": True,
            },
            "cta-copy": {
                "key": "cta-copy",
                "valueType": "string",
                "enabled": True,
                "offVariation": "a",
                "defaultServe": {"kind": "variation", "variation": "b"},
                "variations": [{"key": "a", "value": "Continue"}, {"key": "b", "value": "Check out"}],
                "targets": {},
                "rules": [],
                "prerequisites": [],
                "salt": "s",
                "version": 1,
                "clientSideAvailable": True,
            },
        },
        "segments": {},
    }


def sign(ruleset: Dict[str, Any]) -> str:
    return "ed25519=" + base64url_encode(_ed25519.sign(SEED, canonical_json(ruleset).encode("utf-8")))


class FakeToggle:
    """A tiny Toggle API: ruleset with ETag/304, auth, signatures, telemetry, scripted failures."""

    def __init__(self) -> None:
        self.ruleset: Dict[str, Any] = make_ruleset()
        self.signature: Optional[str] = None
        self.key_id: Optional[str] = None
        self.script: List[Dict[str, Any]] = []  # responses served before the normal ruleset
        self.ruleset_requests: List[Dict[str, Optional[str]]] = []
        self.telemetry: List[Dict[str, Any]] = []
        self.telemetry_status: List[int] = []
        self.lock = threading.Lock()
        fake = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args: Any) -> None:
                pass

            def _send(self, status: int, body: bytes = b"", headers: Optional[Dict[str, str]] = None) -> None:
                self.send_response(status)
                for name, value in (headers or {}).items():
                    self.send_header(name, value)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                if body:
                    self.wfile.write(body)

            def do_GET(self) -> None:
                if self.path == "/redirect/api/v1/sdk/ruleset":
                    self._send(302, headers={"Location": f"http://127.0.0.1:{fake.port}/api/v1/sdk/ruleset"})
                    return
                if self.path != "/api/v1/sdk/ruleset":
                    self._send(404)
                    return
                with fake.lock:
                    fake.ruleset_requests.append(
                        {
                            "authorization": self.headers.get("Authorization"),
                            "if_none_match": self.headers.get("If-None-Match"),
                            "user_agent": self.headers.get("User-Agent"),
                        }
                    )
                    scripted = fake.script.pop(0) if fake.script else None
                    ruleset = fake.ruleset
                    signature = fake.signature
                    key_id = fake.key_id
                if self.headers.get("Authorization") != f"Bearer {SDK_KEY}":
                    self._send(401, b'{"error":"unauthorized"}')
                    return
                if scripted:
                    self._send(scripted["status"], scripted.get("body", b""), scripted.get("headers"))
                    return
                etag = compute_ruleset_etag(ruleset)
                if self.headers.get("If-None-Match") == etag:
                    self._send(304, headers={"ETag": etag})
                    return
                headers = {"ETag": etag, "Content-Type": "application/json"}
                if signature:
                    headers["X-Toggle-Signature"] = signature
                if key_id:
                    headers["X-Toggle-Key-Id"] = key_id
                self._send(200, json.dumps(ruleset).encode("utf-8"), headers)

            def do_POST(self) -> None:
                if self.path != "/api/v1/sdk/telemetry":
                    self._send(404)
                    return
                length = int(self.headers.get("Content-Length", "0"))
                body = json.loads(self.rfile.read(length))
                with fake.lock:
                    status = fake.telemetry_status.pop(0) if fake.telemetry_status else 202
                    if status < 300:
                        fake.telemetry.append(body)
                self._send(status, b"{}")

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.port = self.server.server_address[1]
        self.url = f"http://127.0.0.1:{self.port}"
        self.thread = threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
        self.thread.start()

    def publish(self, ruleset: Dict[str, Any], signed: bool = False) -> None:
        with self.lock:
            self.ruleset = ruleset
            self.signature = sign(ruleset) if signed else None
            self.key_id = KEY_ID if signed else None

    def stop(self) -> None:
        self.server.shutdown()
        self.server.server_close()


class ClientTestCase(unittest.TestCase):
    def setUp(self) -> None:
        self.fake = FakeToggle()
        self.errors: List[ToggleError] = []
        self.clients: List[Toggle] = []

    def tearDown(self) -> None:
        for c in self.clients:
            c.close()
        self.fake.stop()

    def client(self, **kwargs: Any) -> Toggle:
        kwargs.setdefault("sdk_key", SDK_KEY)
        kwargs.setdefault("base_url", self.fake.url)
        kwargs.setdefault("on_error", self.errors.append)
        kwargs.setdefault("telemetry_flush_interval", 0)
        c = Toggle(**kwargs)
        self.clients.append(c)
        return c


class FetchAndPoll(ClientTestCase):
    def test_loads_and_evaluates(self) -> None:
        toggle = self.client()
        toggle.wait_for_initialization(5)
        self.assertTrue(toggle.bool("new-onboarding", False, {"key": "u1"}))
        self.assertEqual(toggle.string("cta-copy", "x", "u1"), "Check out")
        self.assertEqual(toggle.number("cta-copy", 5, "u1"), 5)  # wrong type: default
        d = toggle.detail("new-onboarding", False, {"key": "vip"})
        self.assertEqual((d.value, d.variation, d.reason, d.error_code), (True, "on", "TARGET_MATCH", None))
        missing = toggle.detail("nope", "fallback")
        self.assertEqual((missing.value, missing.reason, missing.error_code), ("fallback", "FLAG_NOT_FOUND", "FLAG_NOT_FOUND"))
        self.assertEqual(set(toggle.all_flags("u1")), {"new-onboarding", "cta-copy"})
        req = self.fake.ruleset_requests[0]
        self.assertEqual(req["authorization"], f"Bearer {SDK_KEY}")
        self.assertTrue((req["user_agent"] or "").startswith("toggle-sdk-python/"))
        self.assertEqual(self.errors, [])

    def test_conditional_fetch_and_refresh(self) -> None:
        toggle = self.client(refresh_interval=0)
        toggle.wait_for_initialization(5)
        etag = toggle.etag
        self.assertEqual(etag, compute_ruleset_etag(self.fake.ruleset))
        self.assertFalse(toggle.refresh())  # 304
        self.assertEqual(self.fake.ruleset_requests[-1]["if_none_match"], etag)
        self.fake.publish(make_ruleset(version=2, value=False))
        self.assertTrue(toggle.refresh())
        self.assertFalse(toggle.bool("new-onboarding", True, "u1"))
        self.assertNotEqual(toggle.etag, etag)

    def test_background_polling_picks_up_changes(self) -> None:
        toggle = self.client(refresh_interval=0.1)
        toggle.wait_for_initialization(5)
        self.fake.publish(make_ruleset(version=3, value=False))
        deadline = time.time() + 5
        while toggle.bool("new-onboarding", True, "u1") and time.time() < deadline:
            time.sleep(0.02)
        self.assertFalse(toggle.bool("new-onboarding", True, "u1"))
        self.assertEqual(toggle.ruleset["version"], 3)  # type: ignore[index]

    def test_older_ruleset_is_ignored(self) -> None:
        toggle = self.client(refresh_interval=0)
        toggle.wait_for_initialization(5)
        self.fake.publish(make_ruleset(version=5))
        toggle.refresh()
        self.fake.publish(make_ruleset(version=4, value=False))
        self.assertFalse(toggle.refresh())
        self.assertEqual(toggle.ruleset["version"], 5)  # type: ignore[index]

    def test_initial_failures_retry_with_backoff(self) -> None:
        self.fake.script = [{"status": 500}, {"status": 503, "headers": {"Retry-After": "0"}}]
        with mock.patch.object(client_module, "_BACKOFF_BASE", 0.01):
            toggle = self.client()
            toggle.wait_for_initialization(5)
        self.assertTrue(toggle.bool("new-onboarding", False, "u1"))
        self.assertEqual([e.code for e in self.errors], ["HTTP_ERROR", "HTTP_ERROR"])
        self.assertEqual(self.errors[0].status, 500)

    def test_gives_up_after_initial_retries(self) -> None:
        self.fake.script = [{"status": 500}] * 10
        with mock.patch.object(client_module, "_BACKOFF_BASE", 0.01):
            toggle = self.client(refresh_interval=0)
            result = toggle.ready(5)
        self.assertEqual(result.status, "error")
        self.assertEqual(result.error.code, "HTTP_ERROR")  # type: ignore[union-attr]
        self.assertEqual(len(self.fake.ruleset_requests), 4)
        self.assertFalse(toggle.bool("new-onboarding", False, "u1"))

    def test_invalid_json_is_reported(self) -> None:
        self.fake.script = [{"status": 200, "body": b"<html>"}]
        with mock.patch.object(client_module, "_BACKOFF_BASE", 0.01):
            toggle = self.client()
            toggle.wait_for_initialization(5)
        self.assertEqual(self.errors[0].code, "INVALID_RULESET")

    def test_redirects_are_not_followed(self) -> None:
        with mock.patch.object(client_module, "_BACKOFF_BASE", 0.01):
            toggle = self.client(base_url=self.fake.url + "/redirect", refresh_interval=0)
            result = toggle.ready(5)
        self.assertEqual(result.status, "error")
        self.assertEqual(result.error.status, 302)  # type: ignore[union-attr]
        self.assertEqual(len(self.fake.ruleset_requests), 0)

    def test_network_error(self) -> None:
        self.fake.stop()
        self.fake = FakeToggle()  # tearDown stops this one
        with mock.patch.object(client_module, "_BACKOFF_BASE", 0.01):
            toggle = self.client(base_url="http://127.0.0.1:9", refresh_interval=0, request_timeout=1)
            result = toggle.ready(10)
        self.assertEqual(result.status, "error")
        self.assertEqual(result.error.code, "NETWORK_ERROR")  # type: ignore[union-attr]

    def test_retry_after_parsing(self) -> None:
        self.assertEqual(client_module._parse_retry_after("120"), 120.0)
        self.assertEqual(client_module._parse_retry_after("99999"), 3600.0)
        self.assertIsNone(client_module._parse_retry_after("soon"))
        self.assertEqual(client_module._parse_retry_after("Wed, 21 Oct 2015 07:28:00 GMT"), 0.0)

    def test_backoff_has_jitter_and_cap(self) -> None:
        delays = [client_module._backoff_delay(1.0, 3, 30.0) for _ in range(50)]
        self.assertTrue(all(4.0 <= d <= 8.0 for d in delays))
        self.assertGreater(len(set(delays)), 1)
        self.assertLessEqual(client_module._backoff_delay(1.0, 20, 30.0), 30.0)


class Auth(ClientTestCase):
    def test_rejected_key_stops_network(self) -> None:
        toggle = self.client(sdk_key="tgl_srv_wrong", refresh_interval=0.05)
        with self.assertRaises(ToggleError) as raised:
            toggle.wait_for_initialization(5)
        self.assertEqual(raised.exception.code, "UNAUTHORIZED")
        self.assertEqual(raised.exception.status, 401)
        self.assertIn("TOGGLE_SDK_KEY", str(raised.exception))
        count = len(self.fake.ruleset_requests)
        time.sleep(0.3)
        self.assertFalse(toggle.refresh())
        self.assertEqual(len(self.fake.ruleset_requests), count)
        self.assertEqual([e.code for e in self.errors], ["UNAUTHORIZED"])
        self.assertFalse(toggle.bool("new-onboarding", False, "u1"))

    def test_missing_key_is_not_configured(self) -> None:
        with mock.patch.dict("os.environ", {}, clear=True):
            toggle = Toggle(base_url=self.fake.url)
        self.clients.append(toggle)
        result = toggle.ready(1)
        self.assertEqual(result.status, "error")
        self.assertEqual(result.error.code, "NOT_CONFIGURED")  # type: ignore[union-attr]
        self.assertIn("TOGGLE_SDK_KEY", str(result.error))

    def test_key_from_environment(self) -> None:
        with mock.patch.dict("os.environ", {"TOGGLE_SDK_KEY": SDK_KEY}):
            toggle = Toggle(base_url=self.fake.url, telemetry_flush_interval=0)
        self.clients.append(toggle)
        toggle.wait_for_initialization(5)
        self.assertTrue(toggle.bool("new-onboarding", False, "u1"))


class Signing(ClientTestCase):
    def test_signed_ruleset_is_accepted(self) -> None:
        self.fake.publish(make_ruleset(), signed=True)
        toggle = self.client(signing_public_key=PUBLIC_KEY, refresh_interval=0)
        toggle.wait_for_initialization(5)
        self.assertTrue(toggle.bool("new-onboarding", False, "u1"))
        self.assertEqual(self.errors, [])

    def test_engine_signed_vectors_are_accepted(self) -> None:
        # A ruleset and signature produced by the TypeScript engine itself.
        v = VECTORS["ed25519"]["signatures"][0]
        with self.fake.lock:
            self.fake.ruleset = VECTORS["rulesets"][v["ruleset"]]
            self.fake.signature = v["header"]
        toggle = self.client(signing_public_key=PUBLIC_KEY, refresh_interval=0)
        toggle.wait_for_initialization(5)
        self.assertEqual(self.errors, [])

    def test_unsigned_ruleset_is_rejected(self) -> None:
        with mock.patch.object(client_module, "_BACKOFF_BASE", 0.01):
            toggle = self.client(signing_public_key=PUBLIC_KEY, refresh_interval=0)
            result = toggle.ready(5)
        self.assertEqual(result.status, "error")
        self.assertEqual(self.errors[0].code, "SIGNATURE_INVALID")
        self.assertIn("missing", str(self.errors[0]))
        self.assertIsNone(toggle.ruleset)

    def test_tampered_ruleset_keeps_last_verified(self) -> None:
        self.fake.publish(make_ruleset(version=1), signed=True)
        toggle = self.client(signing_public_key=PUBLIC_KEY, refresh_interval=0)
        toggle.wait_for_initialization(5)
        tampered = make_ruleset(version=2, value=False)
        with self.fake.lock:
            self.fake.ruleset = tampered
            self.fake.signature = sign(make_ruleset(version=2, value=True))
            self.fake.key_id = KEY_ID
        self.assertFalse(toggle.refresh())
        self.assertEqual(self.errors[-1].code, "SIGNATURE_INVALID")
        self.assertIn("verification failed", str(self.errors[-1]))
        self.assertTrue(toggle.bool("new-onboarding", False, "u1"))
        self.assertEqual(toggle.ruleset["version"], 1)  # type: ignore[index]

    def test_rotated_key_names_both_keys(self) -> None:
        other_seed = bytes(range(32))
        ruleset = make_ruleset()
        with self.fake.lock:
            self.fake.signature = "ed25519=" + base64url_encode(_ed25519.sign(other_seed, canonical_json(ruleset).encode()))
            self.fake.key_id = "ed25519-0000000000000000"
        with mock.patch.object(client_module, "_BACKOFF_BASE", 0.01):
            toggle = self.client(signing_public_key=PUBLIC_KEY, refresh_interval=0)
            toggle.ready(5)
        self.assertIn("ed25519-0000000000000000", str(self.errors[0]))
        self.assertIn(KEY_ID, str(self.errors[0]))
        self.assertIn("rotated", str(self.errors[0]))

    def test_invalid_public_key(self) -> None:
        self.fake.publish(make_ruleset(), signed=True)
        with mock.patch.object(client_module, "_BACKOFF_BASE", 0.01):
            toggle = self.client(signing_public_key="not-a-key", refresh_interval=0)
            toggle.ready(5)
        self.assertEqual(self.errors[0].code, "SIGNING_KEY_INVALID")
        self.assertIsNone(toggle.ruleset)

    def test_bootstrap_is_trusted(self) -> None:
        toggle = Toggle(offline=True, bootstrap=make_ruleset(), signing_public_key=PUBLIC_KEY)
        self.clients.append(toggle)
        self.assertTrue(toggle.bool("new-onboarding", False, "u1"))


class Telemetry(ClientTestCase):
    def test_counts_only(self) -> None:
        toggle = self.client(refresh_interval=0)
        toggle.wait_for_initialization(5)
        for _ in range(3):
            toggle.bool("new-onboarding", False, {"key": "secret-user", "attributes": {"email": "a@b.c"}})
        toggle.string("cta-copy", "x", "secret-user")
        toggle.bool("nope", False, "secret-user")  # not found: not counted
        toggle.all_flags("secret-user")  # not counted without record_exposure
        toggle.flush_telemetry()
        self.assertEqual(len(self.fake.telemetry), 1)
        batch = self.fake.telemetry[0]
        self.assertEqual(set(batch), {"environmentKey", "rulesetVersion", "counts"})
        self.assertEqual(batch["environmentKey"], "development")
        self.assertEqual(batch["rulesetVersion"], 1)
        counts = {(c["flagKey"], c["variationKey"]): c["count"] for c in batch["counts"]}
        self.assertEqual(counts, {("new-onboarding", "on"): 3, ("cta-copy", "b"): 1})
        for c in batch["counts"]:
            self.assertEqual(set(c), {"flagKey", "variationKey", "count"})
        self.assertNotIn("secret-user", json.dumps(self.fake.telemetry))
        self.assertNotIn("a@b.c", json.dumps(self.fake.telemetry))

    def test_batches_of_500(self) -> None:
        toggle = self.client(refresh_interval=0)
        toggle.wait_for_initialization(5)
        for i in range(1200):
            toggle._add_count((f"flag-{i}", "on"), 1)
        toggle.flush_telemetry()
        self.assertEqual([len(b["counts"]) for b in self.fake.telemetry], [500, 500, 200])

    def test_retries_on_5xx_and_drops_on_4xx(self) -> None:
        toggle = self.client(refresh_interval=0)
        toggle.wait_for_initialization(5)
        toggle.bool("new-onboarding", False, "u1")
        self.fake.telemetry_status = [503]
        toggle.flush_telemetry()
        self.assertEqual(self.fake.telemetry, [])
        self.assertEqual(self.errors[-1].code, "HTTP_ERROR")
        toggle.flush_telemetry()  # kept and sent now
        self.assertEqual(self.fake.telemetry[0]["counts"][0]["count"], 1)

        toggle.bool("new-onboarding", False, "u1")
        self.fake.telemetry_status = [400, 400]
        toggle.flush_telemetry()
        toggle.bool("new-onboarding", False, "u1")
        toggle.flush_telemetry()
        self.assertEqual(len(self.fake.telemetry), 1)
        self.assertEqual([e.code for e in self.errors].count("TELEMETRY_REJECTED"), 1)
        toggle.flush_telemetry()  # nothing buffered
        self.assertEqual(len(self.fake.telemetry), 1)

    def test_close_flushes(self) -> None:
        with self.client(refresh_interval=0) as toggle:
            toggle.wait_for_initialization(5)
            toggle.bool("new-onboarding", False, "u1")
        self.assertEqual(len(self.fake.telemetry), 1)
        toggle.close()  # twice is fine

    def test_timer_flushes(self) -> None:
        toggle = self.client(refresh_interval=0, telemetry_flush_interval=0.1)
        toggle.wait_for_initialization(5)
        toggle.bool("new-onboarding", False, "u1")
        deadline = time.time() + 5
        while not self.fake.telemetry and time.time() < deadline:
            time.sleep(0.02)
        self.assertEqual(len(self.fake.telemetry), 1)

    def test_disabled(self) -> None:
        toggle = self.client(refresh_interval=0, telemetry=False)
        toggle.wait_for_initialization(5)
        toggle.bool("new-onboarding", False, "u1")
        toggle.flush_telemetry()
        self.assertEqual(self.fake.telemetry, [])

    def test_buffer_is_capped(self) -> None:
        toggle = self.client(refresh_interval=0)
        for i in range(6000):
            toggle._add_count((f"f{i}", "on"), 1)
        toggle._add_count(("f0", "on"), 20_000_000)
        self.assertEqual(len(toggle._telemetry_counts), 5000)
        self.assertEqual(toggle._telemetry_counts[("f0", "on")], 10_000_000)


class OfflineAndThreads(ClientTestCase):
    def test_offline_bootstrap(self) -> None:
        toggle = Toggle(offline=True, bootstrap=json.dumps(make_ruleset()))
        self.clients.append(toggle)
        self.assertTrue(toggle.is_ready())
        toggle.wait_for_initialization(0.1)
        self.assertTrue(toggle.bool("new-onboarding", False, "u1"))
        self.assertEqual(self.fake.ruleset_requests, [])

    def test_offline_without_bootstrap(self) -> None:
        toggle = Toggle(offline=True)
        self.clients.append(toggle)
        self.assertFalse(toggle.bool("new-onboarding", False, "u1"))
        with self.assertRaises(ToggleError) as raised:
            toggle.wait_for_initialization(0.1)
        self.assertEqual(raised.exception.code, "NOT_CONFIGURED")

    def test_default_context(self) -> None:
        toggle = Toggle(offline=True, bootstrap=make_ruleset(), context={"key": "vip"})
        self.clients.append(toggle)
        self.assertEqual(toggle.detail("new-onboarding", False).reason, "TARGET_MATCH")

    def test_close_before_ready(self) -> None:
        toggle = self.client(base_url="http://127.0.0.1:9", request_timeout=0.5)
        toggle.start()
        toggle.close()
        result = toggle.ready(1)
        self.assertEqual(result.status, "error")
        self.assertEqual(result.error.code, "CLOSED")  # type: ignore[union-attr]

    def test_concurrent_evaluation_during_updates(self) -> None:
        toggle = self.client(refresh_interval=0)
        toggle.wait_for_initialization(5)
        failures: List[BaseException] = []
        stop = threading.Event()

        def evaluate() -> None:
            try:
                while not stop.is_set():
                    value = toggle.bool("new-onboarding", False, "u1")
                    assert isinstance(value, bool)
            except BaseException as err:  # pragma: no cover - reported below
                failures.append(err)

        threads = [threading.Thread(target=evaluate) for _ in range(8)]
        for t in threads:
            t.start()
        for version in range(2, 12):
            self.fake.publish(make_ruleset(version=version, value=version % 2 == 0))
            toggle.refresh()
        stop.set()
        for t in threads:
            t.join()
        self.assertEqual(failures, [])
        self.assertEqual(toggle.ruleset["version"], 11)  # type: ignore[index]
        toggle.flush_telemetry()
        total = sum(c["count"] for b in self.fake.telemetry for c in b["counts"])
        self.assertGreater(total, 0)


class Fork(ClientTestCase):
    @unittest.skipUnless(hasattr(os, "fork"), "needs os.fork")
    def test_child_process_restarts_polling(self) -> None:
        toggle = self.client(refresh_interval=0.05)
        toggle.wait_for_initialization(5)
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", DeprecationWarning)
            pid = os.fork()
        if pid == 0:  # child: the inherited ruleset works and a new poller picks up changes
            code = 1
            try:
                if toggle.bool("new-onboarding", False, "u1") and toggle._thread is not None:
                    deadline = time.time() + 5
                    while toggle.ruleset["version"] != 9 and time.time() < deadline:  # type: ignore[index]
                        time.sleep(0.02)
                    code = 0 if toggle.ruleset["version"] == 9 else 2  # type: ignore[index]
            finally:
                os._exit(code)
        self.fake.publish(make_ruleset(version=9))
        _, status = os.waitpid(pid, 0)
        self.assertEqual(os.waitstatus_to_exitcode(status) if hasattr(os, "waitstatus_to_exitcode") else status >> 8, 0)


class TestClientHelper(unittest.TestCase):
    def test_fixed_values(self) -> None:
        toggle = TestClient(flags={"new-checkout": True, "rate-limit": 60, "copy": "Hi", "cfg": {"a": 1}})
        self.assertTrue(toggle.bool("new-checkout", False))
        self.assertEqual(toggle.number("rate-limit", 0), 60)
        self.assertEqual(toggle.string("copy", ""), "Hi")
        self.assertEqual(toggle.json("cfg", {}), {"a": 1})
        self.assertEqual(toggle.number("new-checkout", 7), 7)  # wrong type behaves like production
        self.assertEqual(toggle.detail("missing", False).reason, "FLAG_NOT_FOUND")
        d = toggle.detail("new-checkout", False, {"key": "u"})
        self.assertEqual((d.variation, d.reason), ("on", "FALLTHROUGH"))

    def test_set_and_remove(self) -> None:
        toggle = TestClient(flags={"new-checkout": True})
        toggle.set_flag("new-checkout", False)
        self.assertFalse(toggle.bool("new-checkout", True))
        toggle.set_flags({"a": "x", "b": 2})
        self.assertEqual((toggle.string("a", ""), toggle.number("b", 0)), ("x", 2))
        toggle.remove_flag("a")
        self.assertEqual(toggle.string("a", "gone"), "gone")
        self.assertEqual(set(toggle.all_flags()), {"new-checkout", "b"})

    def test_pinned_details(self) -> None:
        toggle = TestClient(
            flags={"checkout": "treatment"},
            details={"checkout": {"variation": "b", "reason": "RULE_MATCH", "rule_id": "beta"}},
        )
        d = toggle.detail("checkout", "control")
        self.assertEqual((d.value, d.variation, d.reason, d.rule_id), ("treatment", "b", "RULE_MATCH", "beta"))
        self.assertEqual(toggle.all_flags()["checkout"].reason, "RULE_MATCH")
        self.assertEqual(toggle.detail("checkout", 5).reason, "TYPE_MISMATCH")

    def test_copy_does_not_share_state(self) -> None:
        flags = {"x": True}
        toggle = TestClient(flags=flags)
        flags["x"] = False
        self.assertTrue(toggle.bool("x", False))
        self.assertIsNot(copy.copy(flags), flags)


if __name__ == "__main__":
    unittest.main()
