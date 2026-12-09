"""Payload sealing for public workflow inputs and results (owner directive 2026-12-09).

The repository is public; what the owner asks and what comes back must not be readable there. The app seals
each text input (src/lib/payloadSeal.ts); a workflow opens it with the key in the FC_PAYLOAD_KEY secret, and
seals its result before it reaches a public branch or artifact.

Format v1: "fcenc:v1:" + base64( iv[12] || AES-256-GCM( deflate-raw( utf-8 text ) ) ). Pinned to the same
test vector as the TypeScript side (test_payload_seal.py, payloadSeal.test.ts).

CLI (used by the workflows):
    python payload_seal.py seal FILE      seal FILE in place (no-op if already sealed)
"""

from __future__ import annotations

import base64
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
import zlib

SEALED_PREFIX = "fcenc:v1:"
OIDC_AUDIENCE = "forgeclaw-relay"
_KEY_CACHE: list[str] = []


def get_key() -> str:
    """FC_PAYLOAD_KEY if the workflow has it; otherwise fetched from the relay with this job's GitHub OIDC token.

    The relay hands the key only to qwen3-8b.yml or nexus-intelligence.yml of this repository running on main
    (relay/worker.js verifyActionsOidc). Needs `permissions: id-token: write` and RELAY_URL. The key is masked
    in the log the moment it is known.
    """
    if _KEY_CACHE:
        return _KEY_CACHE[0]
    key = os.environ.get("FC_PAYLOAD_KEY", "").strip()
    if not key:
        req_url = os.environ.get("ACTIONS_ID_TOKEN_REQUEST_URL", "")
        req_token = os.environ.get("ACTIONS_ID_TOKEN_REQUEST_TOKEN", "")
        relay = os.environ.get("RELAY_URL", "").strip().rstrip("/")
        if not (req_url and req_token and relay):
            raise RuntimeError("no FC_PAYLOAD_KEY, and no OIDC token or RELAY_URL to fetch it with")
        sep = "&" if "?" in req_url else "?"
        oidc_req = urllib.request.Request(f"{req_url}{sep}audience={urllib.parse.quote(OIDC_AUDIENCE)}", headers={"Authorization": f"Bearer {req_token}"})
        with urllib.request.urlopen(oidc_req, timeout=20) as res:
            oidc = json.load(res)["value"]
        key_req = urllib.request.Request(f"{relay}/v1/payload-key/actions", headers={"Authorization": f"Bearer {oidc}", "User-Agent": "forgeclaw-workflow"})
        try:
            with urllib.request.urlopen(key_req, timeout=20) as res:
                key = json.load(res)["key"]
        except urllib.error.HTTPError as error:  # name the status in the log; the body never holds the key on failure
            raise RuntimeError(f"relay refused the payload key: HTTP {error.code}") from None
    print(f"::add-mask::{key}")
    _KEY_CACHE.append(key)
    return key


def _aesgcm(key_b64: str):
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM

    raw = base64.b64decode(key_b64.strip())
    if len(raw) != 32:
        raise ValueError("payload key must be 32 bytes")
    return AESGCM(raw)


def is_sealed(text: str) -> bool:
    return text.lstrip().startswith(SEALED_PREFIX)


def seal(text: str, key_b64: str, iv: bytes | None = None) -> str:
    compressor = zlib.compressobj(wbits=-15)
    packed = compressor.compress(text.encode("utf-8")) + compressor.flush()
    iv = iv if iv is not None else os.urandom(12)
    return SEALED_PREFIX + base64.b64encode(iv + _aesgcm(key_b64).encrypt(iv, packed, None)).decode("ascii")


def open_sealed(text: str, key_b64: str) -> str:
    data = base64.b64decode(text.strip()[len(SEALED_PREFIX):])
    if len(data) < 12 + 16:
        raise ValueError("sealed payload is truncated")
    packed = _aesgcm(key_b64).decrypt(data[:12], data[12:], None)
    return zlib.decompress(packed, wbits=-15).decode("utf-8")


def open_inputs(*values: str) -> tuple[bool, list[str]]:
    """Open every sealed value with the payload key (get_key). Returns (any_sealed, values). Raises if a sealed value can't be opened."""
    sealed = any(is_sealed(v) for v in values if v)
    if not sealed:
        return False, list(values)
    key = get_key()
    return True, [open_sealed(v, key) if v and is_sealed(v) else v for v in values]


def seal_file(path: str) -> None:
    key = get_key()
    with open(path, encoding="utf-8") as handle:
        text = handle.read()
    if is_sealed(text):
        return
    with open(path, "w", encoding="utf-8") as handle:
        handle.write(seal(text, key))


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "seal":
        seal_file(sys.argv[2])
    else:
        print(__doc__)
        sys.exit(2)
