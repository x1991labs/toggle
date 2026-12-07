"""Checks the Python engine against vectors generated from the TypeScript engine.

Regenerate with ``node sdks/python/scripts/generate_vectors.mjs``. Every case must match.
"""

from __future__ import annotations

import json
import math
import unittest
from pathlib import Path
from typing import Any, Dict

from toggle_sdk import _ed25519
from toggle_sdk.engine import (
    canonical_json,
    compare_semver,
    compute_bucket,
    compute_ruleset_etag,
    evaluate_all,
    evaluate_flag,
    js_number_to_string,
    js_object_keys,
    murmur3_32,
    parse_semver,
)
from toggle_sdk.signing import base64url_decode, signing_key_id, verify_ruleset

VECTORS: Dict[str, Any] = json.loads((Path(__file__).parent / "vectors.json").read_text(encoding="utf-8"))


def _same(a: Any, b: Any) -> bool:
    """JSON equality that keeps booleans apart from numbers and compares numbers as doubles."""
    if isinstance(a, bool) or isinstance(b, bool):
        return type(a) is type(b) and a == b
    if isinstance(a, (int, float)) and isinstance(b, (int, float)):
        return float(a) == float(b)
    if isinstance(a, dict) and isinstance(b, dict):
        return a.keys() == b.keys() and all(_same(a[k], b[k]) for k in a)
    if isinstance(a, list) and isinstance(b, list):
        return len(a) == len(b) and all(_same(x, y) for x, y in zip(a, b))
    return type(a) is type(b) and a == b


class HashParity(unittest.TestCase):
    def test_murmur3_vectors(self) -> None:
        for v in VECTORS["murmur"]:
            self.assertEqual(murmur3_32(v["input"], v["seed"]), v["hash"], repr(v["input"][:40]))

    def test_pinned_engine_vectors(self) -> None:
        # The same pinned values as packages/engine/tests/hash.test.ts.
        self.assertEqual(murmur3_32("", 0), 0)
        self.assertEqual(murmur3_32("hello", 0), 0x248BFA47)
        self.assertEqual(murmur3_32("The quick brown fox jumps over the lazy dog", 0), 0x2E4FF723)
        self.assertEqual(murmur3_32("hello", 1), 0xBB4ABCAD)

    def test_bucket_vectors(self) -> None:
        for v in VECTORS["buckets"]:
            self.assertEqual(compute_bucket(v["flagKey"], v["salt"], v["bucketKey"]), v["bucket"])

    def test_number_to_string(self) -> None:
        for v in VECTORS["numberStrings"]:
            n = v["n"] if v["isInf"] == 0 else math.inf * v["isInf"]
            self.assertEqual(js_number_to_string(n), v["s"], repr(n))
        self.assertEqual(js_number_to_string(10**400), "Infinity")
        self.assertEqual(js_number_to_string(12345678901234567890), "12345678901234567000")


class SemverParity(unittest.TestCase):
    def test_compare_vectors(self) -> None:
        for v in VECTORS["semver"]:
            a = parse_semver(v["a"])
            b = parse_semver(v["b"])
            got = compare_semver(a, b) if a and b else None
            self.assertEqual(got, v["cmp"], f"{v['a']!r} vs {v['b']!r}")


class EvaluationParity(unittest.TestCase):
    def test_every_case_matches(self) -> None:
        rulesets = VECTORS["rulesets"]
        mismatches = []
        for i, case in enumerate(VECTORS["cases"]):
            ruleset = rulesets[case["ruleset"]] if case["ruleset"] is not None else None
            detail = evaluate_flag(ruleset, case["flagKey"], case["context"], case["default"])
            if not _same(detail.to_dict(), case["expected"]):
                mismatches.append((i, case["flagKey"], detail.to_dict(), case["expected"]))
        self.assertEqual(mismatches[:5], [], f"{len(mismatches)} of {len(VECTORS['cases'])} cases differ")
        self.assertGreaterEqual(len(VECTORS["cases"]), 500)

    def test_evaluate_all_matches(self) -> None:
        rulesets = VECTORS["rulesets"]
        for case in VECTORS["allCases"]:
            got = evaluate_all(rulesets[case["ruleset"]], case["context"])
            self.assertEqual(list(got.keys()), list(case["expected"].keys()))
            for key, detail in got.items():
                self.assertTrue(_same(detail.to_dict(), case["expected"][key]), key)

    def test_every_operator_and_reason_is_covered(self) -> None:
        operators = set()
        for ruleset in VECTORS["rulesets"]:
            for flag in ruleset["flags"].values():
                for rule in flag["rules"]:
                    operators.update(c["operator"] for c in rule["clauses"])
        self.assertEqual(len(operators), 19)
        reasons = {c["expected"]["reason"] for c in VECTORS["cases"]}
        self.assertTrue(
            {"OFF", "TARGET_MATCH", "RULE_MATCH", "PREREQUISITE_FAILED", "FALLTHROUGH", "FLAG_NOT_FOUND", "TYPE_MISMATCH", "ERROR"}
            <= reasons
        )
        codes = {c["expected"].get("errorCode") for c in VECTORS["cases"]}
        for code in ("BUCKET_BY_MISSING", "PREREQUISITE_CYCLE", "EVALUATION_FAILED", "INVALID_OFF_VARIATION"):
            self.assertIn(code, codes)

    def test_target_order_follows_javascript(self) -> None:
        # Integer-like keys come first, ascending, whatever the dict's insertion order.
        self.assertEqual(js_object_keys({"b": 1, "10": 2, "2": 3, "a": 4}), ["2", "10", "b", "a"])
        ruleset = next(r for r in VECTORS["rulesets"] if "numeric-variations" in r["flags"])
        flag = dict(ruleset["flags"]["numeric-variations"])
        flag["targets"] = {"b": ["u1"], "a": ["u3", "u4"], "10": ["u1", "u2"], "2": ["u2", "u3"]}
        reordered = dict(ruleset, flags=dict(ruleset["flags"], **{"numeric-variations": flag}))
        for key, expected in (("u1", "10"), ("u2", "2"), ("u3", "2"), ("u4", "a")):
            detail = evaluate_flag(reordered, "numeric-variations", {"key": key}, "")
            self.assertEqual(detail.variation, expected)

    def test_python_ints_bucket_like_javascript_numbers(self) -> None:
        ruleset = next(r for r in VECTORS["rulesets"] if "bucket-number" in r["flags"])
        as_int = evaluate_flag(ruleset, "bucket-number", {"key": "u", "attributes": {"score": 42}}, False)
        as_float = evaluate_flag(ruleset, "bucket-number", {"key": "u", "attributes": {"score": 42.0}}, False)
        self.assertEqual(as_int.bucket, compute_bucket("bucket-number", "hand", "42"))
        self.assertEqual(as_int, as_float)
        as_bool = evaluate_flag(ruleset, "bucket-number", {"key": "u", "attributes": {"score": True}}, False)
        self.assertEqual(as_bool.bucket, compute_bucket("bucket-number", "hand", "true"))


class SigningParity(unittest.TestCase):
    def test_canonical_json(self) -> None:
        for v in VECTORS["canonical"]:
            self.assertEqual(canonical_json(v["value"]), v["json"])

    def test_etags(self) -> None:
        for v in VECTORS["etags"]:
            self.assertEqual(compute_ruleset_etag(VECTORS["rulesets"][v["ruleset"]]), v["etag"])

    def test_engine_signatures_verify(self) -> None:
        ed = VECTORS["ed25519"]
        self.assertEqual(signing_key_id(ed["publicKey"]), ed["keyId"])
        for v in ed["signatures"]:
            ruleset = VECTORS["rulesets"][v["ruleset"]]
            self.assertEqual(canonical_json(ruleset), v["canonical"])
            self.assertTrue(verify_ruleset(ruleset, v["header"], ed["publicKey"]))
            self.assertTrue(verify_ruleset(ruleset, v["signature"], ed["publicKey"]))

    def test_tampering_fails(self) -> None:
        ed = VECTORS["ed25519"]
        v = ed["signatures"][0]
        ruleset = json.loads(json.dumps(VECTORS["rulesets"][v["ruleset"]]))
        ruleset["version"] += 1
        self.assertFalse(verify_ruleset(ruleset, v["header"], ed["publicKey"]))
        original = VECTORS["rulesets"][v["ruleset"]]
        other = VECTORS["rulesets"][ed["signatures"][1]["ruleset"]]
        self.assertFalse(verify_ruleset(original, ed["signatures"][1]["header"], ed["publicKey"]))
        self.assertFalse(verify_ruleset(other, v["header"], ed["publicKey"]))
        self.assertFalse(verify_ruleset(original, "hmac=" + v["signature"], ed["publicKey"]))
        self.assertFalse(verify_ruleset(original, v["header"], "not-a-key"))
        self.assertFalse(verify_ruleset(original, "ed25519=" + v["signature"][:-4], ed["publicKey"]))

    def test_rfc8032_vectors(self) -> None:
        for v in VECTORS["ed25519"]["rfc8032"]:
            secret = bytes.fromhex(v["secret"])
            public = bytes.fromhex(v["public"])
            message = bytes.fromhex(v["message"])
            signature = bytes.fromhex(v["signature"])
            self.assertEqual(_ed25519.public_key_from_seed(secret), public, v["name"])
            self.assertEqual(_ed25519.sign(secret, message), signature, v["name"])
            self.assertTrue(_ed25519.verify(public, message, signature), v["name"])
            bad = bytearray(signature)
            bad[0] ^= 1
            self.assertFalse(_ed25519.verify(public, message, bytes(bad)), v["name"])
            self.assertFalse(_ed25519.verify(public, message + b"x", signature), v["name"])

    def test_signature_with_s_above_group_order_is_rejected(self) -> None:
        v = VECTORS["ed25519"]["rfc8032"][0]
        signature = bytes.fromhex(v["signature"])
        s = int.from_bytes(signature[32:], "little") + _ed25519._L
        forged = signature[:32] + s.to_bytes(32, "little")
        self.assertFalse(_ed25519.verify(bytes.fromhex(v["public"]), b"", forged))

    def test_python_signer_matches_engine(self) -> None:
        ed = VECTORS["ed25519"]
        pkcs8 = base64url_decode(ed["testOnlyPrivateKeyPkcs8"])
        assert pkcs8 is not None
        seed = pkcs8[-32:]
        v = ed["signatures"][2]
        sig = _ed25519.sign(seed, v["canonical"].encode("utf-8"))
        self.assertEqual(sig, base64url_decode(v["signature"]))


if __name__ == "__main__":
    unittest.main()
