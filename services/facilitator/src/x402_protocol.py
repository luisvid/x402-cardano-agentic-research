"""x402 header encoding, decoding, and verification for Cardano."""

from __future__ import annotations

import base64
import json
import logging
from typing import Any

logger = logging.getLogger(__name__)

VALID_NETWORKS = {"cardano", "cardano-mainnet", "cardano-preprod"}


def decode_x_payment_b64(x_payment_b64: str) -> dict[str, Any]:
    """Decode a base64-encoded X-PAYMENT header to a dict."""
    raw = base64.b64decode(x_payment_b64)
    return json.loads(raw.decode("utf-8"))


def encode_response(obj: dict[str, Any]) -> str:
    """Encode a dict to base64 JSON for X-PAYMENT-RESPONSE header."""
    return base64.b64encode(json.dumps(obj).encode("utf-8")).decode("utf-8")


def verify_payment_header(x_payment: dict[str, Any]) -> tuple[bool, str | None]:
    """Validate x402 header structure. Returns (is_valid, invalid_reason)."""
    if x_payment.get("x402Version") != 1:
        return False, "invalid_x402_version"

    if x_payment.get("scheme") != "exact":
        return False, "invalid_scheme"

    net = x_payment.get("network")
    if net not in VALID_NETWORKS:
        return False, "invalid_network"

    payload = x_payment.get("payload") or {}
    tx_b64 = payload.get("transaction")
    if not isinstance(tx_b64, str) or not tx_b64.strip():
        return False, "invalid_payload"

    # Verify the transaction payload is valid base64
    try:
        base64.b64decode(tx_b64)
    except Exception:
        return False, "invalid_payload"

    return True, None


def extract_payment_params(accepts: list[dict[str, Any]]) -> dict[str, Any] | None:
    """Extract payTo, unit, and min_amount from the accepts array."""
    if not accepts:
        return None
    acc = accepts[0]
    pay_to = acc.get("payTo")
    policy = (acc.get("asset") or "").lower()
    name_hex = ((acc.get("extra") or {}).get("assetNameHex") or "").lower()
    unit = policy + name_hex
    min_amount = int(acc.get("maxAmountRequired") or 0)
    return {"pay_to": pay_to, "unit": unit, "min_amount": min_amount}
