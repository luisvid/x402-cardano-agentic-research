"""Blockfrost API client for transaction submission and settlement verification."""

from __future__ import annotations

import logging
import os
import time

import requests

logger = logging.getLogger(__name__)


def _get_config() -> tuple[str, str]:
    """Read Blockfrost config lazily so load_dotenv() in server.py runs first."""
    project_id = os.environ.get("BLOCKFROST_PROJECT_ID", "")
    network = os.environ.get("NETWORK", "cardano-preprod")
    base_url = (
        "https://cardano-mainnet.blockfrost.io/api/v0"
        if network == "cardano-mainnet"
        else "https://cardano-preprod.blockfrost.io/api/v0"
    )
    return project_id, base_url


def submit_tx(raw_cbor: bytes) -> tuple[bool, str | None, str | None]:
    """Submit a signed transaction to Blockfrost. Returns (ok, tx_hash, error)."""
    project_id, base_url = _get_config()
    if not project_id:
        return False, None, "BLOCKFROST_PROJECT_ID not set"

    url = f"{base_url}/tx/submit"
    headers = {"project_id": project_id, "Content-Type": "application/cbor"}

    try:
        r = requests.post(url, headers=headers, data=raw_cbor, timeout=30)
    except requests.RequestException as e:
        logger.error("Blockfrost submit error: %s", e)
        return False, None, "network_error"

    if r.ok:
        tx_hash = r.text.strip().strip('"')
        logger.info("Transaction submitted: %s", tx_hash)
        return True, tx_hash, None

    logger.warning("Blockfrost submit failed: %s %s", r.status_code, r.text[:200])
    return False, None, "invalid_transaction_state"


def check_tx_output(
    tx_hash: str,
    pay_to: str,
    unit: str,
    min_amount: int,
    wait_seconds: int = 20,
) -> bool:
    """Poll Blockfrost UTxOs to verify payment reached the expected address."""
    project_id, base_url = _get_config()
    if not project_id:
        return False

    headers = {"project_id": project_id}
    deadline = time.time() + wait_seconds

    while time.time() < deadline:
        utx_url = f"{base_url}/txs/{tx_hash}/utxos"
        try:
            r = requests.get(utx_url, headers=headers, timeout=15)
        except requests.RequestException:
            time.sleep(1.0)
            continue

        if r.status_code == 404:
            time.sleep(1.0)
            continue
        if not r.ok:
            time.sleep(1.0)
            continue

        data = r.json()
        for out in data.get("outputs", []):
            if out.get("address") != pay_to:
                continue
            for amt in out.get("amount", []):
                if amt.get("unit") == unit and int(amt.get("quantity", 0)) >= min_amount:
                    logger.info("Settlement confirmed: %s", tx_hash)
                    return True
        time.sleep(1.0)

    logger.warning("Settlement timeout for tx %s after %ds", tx_hash, wait_seconds)
    return False
