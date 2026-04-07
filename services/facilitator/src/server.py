"""
x402 Cardano Facilitator — FastAPI service.

Verifies x402 payment headers, submits signed Cardano transactions to
Blockfrost, and polls UTxO outputs for settlement confirmation.

Ported from the Flask reference at x402-cardano-examples/facilitator_server/.
"""

from __future__ import annotations

import base64
import hashlib
import logging
import os

from dotenv import load_dotenv

# Load .env BEFORE importing submodules so they can read env vars
load_dotenv(dotenv_path=os.path.join(os.path.dirname(__file__), "..", "..", "..", ".env"))

from fastapi import FastAPI
from pydantic import BaseModel

from .blockfrost import check_tx_output, submit_tx
from .x402_protocol import (
    decode_x_payment_b64,
    extract_payment_params,
    verify_payment_header,
)

logging.basicConfig(level=os.environ.get("LOG_LEVEL", "INFO").upper())
logger = logging.getLogger(__name__)

NETWORK = os.environ.get("NETWORK", "cardano-preprod")

app = FastAPI(title="x402 Cardano Facilitator", version="0.1.0")

# ── Idempotency cache: SHA256(cbor) → tx_hash ──
SUBMITTED: dict[str, str] = {}


# ── Request / Response models ──


class VerifyRequest(BaseModel):
    x_payment_b64: str
    payment_requirements: dict | None = None


class SettleRequest(BaseModel):
    x_payment_b64: str
    payment_requirements: dict


class StatusRequest(BaseModel):
    transaction: str
    payment_requirements: dict


# ── Endpoints ──


@app.get("/health")
async def health():
    return {"ok": True}


@app.get("/supported")
async def supported():
    return {"kinds": [{"x402Version": 1, "scheme": "exact", "network": NETWORK}]}


@app.post("/verify")
async def verify(req: VerifyRequest):
    try:
        x_payment = decode_x_payment_b64(req.x_payment_b64)
    except Exception:
        return {"isValid": False, "invalidReason": "invalid_payload"}

    is_valid, reason = verify_payment_header(x_payment)
    if not is_valid:
        return {"isValid": False, "invalidReason": reason}

    return {"isValid": True}


@app.post("/settle")
async def settle(req: SettleRequest):
    accepts = (req.payment_requirements.get("accepts") or [])[:1]
    params = extract_payment_params(accepts)
    if not params:
        return {"success": False, "errorReason": "invalid_payment_requirements", "transaction": ""}

    # Decode the transaction CBOR
    try:
        x_payment = decode_x_payment_b64(req.x_payment_b64)
        tx_b64 = (x_payment.get("payload") or {}).get("transaction")
        raw_cbor = base64.b64decode(tx_b64)
    except Exception:
        return {"success": False, "errorReason": "invalid_payload", "transaction": ""}

    # Idempotency: don't resubmit if we've seen this exact tx
    key = hashlib.sha256(raw_cbor).hexdigest()
    if key in SUBMITTED:
        tx_hash = SUBMITTED[key]
        ok = check_tx_output(tx_hash, params["pay_to"], params["unit"], params["min_amount"], wait_seconds=1)
        if ok:
            return {"success": True, "transaction": tx_hash, "network": NETWORK}
        return _pending_response(tx_hash)

    # First submission
    ok, tx_hash, err = submit_tx(raw_cbor)
    if not ok:
        logger.warning("Settlement submit failed: %s", err)
        return {"success": False, "errorReason": err or "invalid_transaction_state", "transaction": ""}

    SUBMITTED[key] = tx_hash
    return _pending_response(tx_hash)


@app.post("/status")
async def status(req: StatusRequest):
    accepts = (req.payment_requirements.get("accepts") or [])[:1]
    params = extract_payment_params(accepts)
    if not req.transaction or not params:
        return {"success": False, "errorReason": "invalid_payment_requirements", "transaction": req.transaction or ""}

    try:
        ok = check_tx_output(req.transaction, params["pay_to"], params["unit"], params["min_amount"], wait_seconds=5)
        if ok:
            return {"success": True, "transaction": req.transaction, "network": NETWORK}
        return _pending_response(req.transaction)
    except Exception:
        return {"success": False, "errorReason": "unexpected_settle_error", "transaction": req.transaction}


def _pending_response(tx_hash: str) -> dict:
    return {"success": False, "errorReason": "invalid_transaction_state", "transaction": tx_hash, "pending": True}
