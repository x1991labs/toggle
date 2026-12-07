"""Ruleset signatures: Ed25519 over the canonical JSON, as ``signing.ts`` defines them."""

from __future__ import annotations

import base64
import hashlib
import re
from typing import Any, Mapping, Optional, Tuple

from . import _ed25519
from .engine import _utf8, canonical_json

__all__ = [
    "SIGNATURE_ALGORITHM",
    "base64url_decode",
    "base64url_encode",
    "parse_signature_header",
    "signing_key_id",
    "verify_ruleset",
]

SIGNATURE_ALGORITHM = "ed25519"

_B64URL_RE = re.compile(r"[A-Za-z0-9_-]*={0,2}", re.ASCII)
_SIGNATURE_RE = re.compile(r"[A-Za-z0-9_-]+", re.ASCII)


def base64url_encode(data: bytes) -> str:
    """Unpadded base64url."""
    return base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")


def base64url_decode(text: Any) -> Optional[bytes]:
    """Decodes padded or unpadded base64url. Returns None for malformed input."""
    if not isinstance(text, str) or not _B64URL_RE.fullmatch(text):
        return None
    stripped = text.rstrip("=")
    if len(stripped) % 4 == 1:
        return None
    try:
        return base64.urlsafe_b64decode(stripped + "=" * ((4 - len(stripped) % 4) % 4))
    except (ValueError, TypeError):
        return None


def parse_signature_header(value: Optional[str]) -> Optional[Tuple[str, str]]:
    """Parses ``ed25519=<base64url>``. Returns ``("ed25519", signature)`` or None."""
    if not value:
        return None
    trimmed = value.strip()
    eq = trimmed.find("=")
    if eq == -1:
        return None
    algorithm = trimmed[:eq].lower()
    signature = trimmed[eq + 1 :]
    if algorithm != SIGNATURE_ALGORITHM or not _SIGNATURE_RE.fullmatch(signature):
        return None
    return ("ed25519", signature)


def _public_key_bytes(public_key: str) -> bytes:
    raw = base64url_decode(public_key.strip())
    if raw is None or len(raw) != 32:
        raise ValueError("Signing public key must be 32 raw bytes, base64url-encoded")
    return raw


def signing_key_id(public_key: str) -> str:
    """``ed25519-`` plus the first 16 hex characters of SHA-256 of the raw public key."""
    raw = _public_key_bytes(public_key)
    return "ed25519-" + hashlib.sha256(raw).hexdigest()[:16]


def verify_ruleset(ruleset: Mapping[str, Any], signature: str, public_key: str) -> bool:
    """Verifies an Ed25519 signature over the canonical JSON of a parsed ruleset.

    ``signature`` is the bare base64url signature or the whole header value
    (``ed25519=<signature>``). Never raises: malformed input verifies as False.
    """
    try:
        parsed = parse_signature_header(signature)
        bare = parsed[1] if parsed else signature
        sig = base64url_decode(bare)
        if sig is None or len(sig) != 64:
            return False
        key = _public_key_bytes(public_key)
        return _ed25519.verify(key, _utf8(canonical_json(ruleset)), sig)
    except Exception:
        return False
