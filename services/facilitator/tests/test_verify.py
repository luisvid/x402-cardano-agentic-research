"""Tests for the facilitator /verify endpoint and x402 protocol validation."""

import base64
import json

import pytest
from httpx import ASGITransport, AsyncClient

from src.server import app


def make_header(x402_version=1, scheme="exact", network="cardano-preprod", tx_b64=None):
    """Build a base64-encoded X-PAYMENT header."""
    if tx_b64 is None:
        tx_b64 = base64.b64encode(b"fake-cbor").decode()
    obj = {
        "x402Version": x402_version,
        "scheme": scheme,
        "network": network,
        "payload": {"transaction": tx_b64},
    }
    return base64.b64encode(json.dumps(obj).encode()).decode()


@pytest.fixture
def client():
    transport = ASGITransport(app=app)
    return AsyncClient(transport=transport, base_url="http://test")


@pytest.mark.asyncio
async def test_health(client):
    resp = await client.get("/health")
    assert resp.status_code == 200
    assert resp.json()["ok"] is True


@pytest.mark.asyncio
async def test_supported(client):
    resp = await client.get("/supported")
    assert resp.status_code == 200
    kinds = resp.json()["kinds"]
    assert len(kinds) == 1
    assert kinds[0]["scheme"] == "exact"


@pytest.mark.asyncio
async def test_verify_valid(client):
    header = make_header()
    resp = await client.post("/verify", json={"x_payment_b64": header})
    assert resp.status_code == 200
    assert resp.json()["isValid"] is True


@pytest.mark.asyncio
async def test_verify_invalid_version(client):
    header = make_header(x402_version=2)
    resp = await client.post("/verify", json={"x_payment_b64": header})
    assert resp.status_code == 200
    data = resp.json()
    assert data["isValid"] is False
    assert data["invalidReason"] == "invalid_x402_version"


@pytest.mark.asyncio
async def test_verify_invalid_scheme(client):
    header = make_header(scheme="streaming")
    resp = await client.post("/verify", json={"x_payment_b64": header})
    data = resp.json()
    assert data["isValid"] is False
    assert data["invalidReason"] == "invalid_scheme"


@pytest.mark.asyncio
async def test_verify_invalid_network(client):
    header = make_header(network="ethereum")
    resp = await client.post("/verify", json={"x_payment_b64": header})
    data = resp.json()
    assert data["isValid"] is False
    assert data["invalidReason"] == "invalid_network"


@pytest.mark.asyncio
async def test_verify_accepts_cardano_mainnet(client):
    header = make_header(network="cardano-mainnet")
    resp = await client.post("/verify", json={"x_payment_b64": header})
    assert resp.json()["isValid"] is True


@pytest.mark.asyncio
async def test_verify_accepts_cardano_generic(client):
    header = make_header(network="cardano")
    resp = await client.post("/verify", json={"x_payment_b64": header})
    assert resp.json()["isValid"] is True


@pytest.mark.asyncio
async def test_verify_invalid_payload(client):
    # Not valid base64
    bad = base64.b64encode(json.dumps({
        "x402Version": 1,
        "scheme": "exact",
        "network": "cardano-preprod",
        "payload": {"transaction": "!!!not-base64!!!"},
    }).encode()).decode()
    resp = await client.post("/verify", json={"x_payment_b64": bad})
    data = resp.json()
    assert data["isValid"] is False
    assert data["invalidReason"] == "invalid_payload"


@pytest.mark.asyncio
async def test_verify_garbled_header(client):
    resp = await client.post("/verify", json={"x_payment_b64": "not-valid-b64-!!!"})
    data = resp.json()
    assert data["isValid"] is False
