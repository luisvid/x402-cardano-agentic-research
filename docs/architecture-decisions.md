# Architecture Decisions

Technical design decisions for the x402 Cardano Agentic Research project and their rationale.

---

## ADR-001: Hybrid TypeScript + Python Stack

**Decision:** Keep TypeScript for buyer-agent and provider-gateway, Python for facilitator and research-engine.

**Context:** The original EVM project uses TypeScript because the `@x402/*` SDK libraries are TypeScript-only. For Cardano, no x402 SDK exists in any language — we write custom payment handling regardless. A fully Python rewrite was considered.

**Rationale:**
- Only 2 files contain payment-specific code (`x402-client.ts` → `cardano-client.ts`, `middleware/x402.ts` → `x402-cardano.ts`). The other ~15 files (agent loop, budget tracker, CLI, audit store, routes, schemas, display, engine client) are payment-agnostic and copy verbatim.
- Rewriting the entire agent in Python would lose the existing Commander CLI, Vitest test suite, Zod validation schemas, and pino structured logging — all for no functional benefit.
- The facilitator is naturally Python (ported from a Flask reference implementation), and the research engine is already Python (LangGraph + LangChain).

**Trade-off:** Two languages to maintain, but minimal cross-language complexity — the services communicate only via HTTP.

---

## ADR-002: Lucid Evolution for Cardano Transaction Building

**Decision:** Use `@lucid-evolution/lucid` (v0.4.x) in Node.js for server-side transaction building and signing.

**Alternatives considered:**
- **PyCardano** (Python): Mature, well-documented. Would require either rewriting the buyer agent in Python or running a Python sidecar for transaction signing.
- **cardano-cli**: Command-line tool. Would require spawning subprocesses and managing CBOR files on disk.
- **cardano-serialization-lib (CSL)**: Low-level WASM library. Powerful but verbose — Lucid wraps it.

**Rationale:**
- Lucid Evolution runs natively in Node.js with no browser dependencies.
- Provides `selectWallet.fromPrivateKey()` and `selectWallet.fromSeed()` for headless signing.
- Handles UTxO coin selection, min-ADA requirements, and change calculation automatically.
- The Blockfrost provider integration is built-in.
- Active development by Anastasia Labs.

**Known issues:**
- `libsodium-wrappers-sumo` has an ESM resolution bug in pnpm — fixed with a postinstall symlink script (`scripts/fix-libsodium.cjs`).
- The `Lucid()` constructor requires a Provider — cannot create instances without Blockfrost (even for offline key generation). We use CML directly for wallet generation in `setup-wallets.ts`.

---

## ADR-003: Self-Hosted Facilitator Service

**Decision:** Run the x402 facilitator as a standalone Python/FastAPI service rather than embedding it in the gateway or using a hosted service.

**Context:** The EVM version uses a hosted facilitator at `x402.org/facilitator`. No equivalent exists for Cardano. The reference implementation (`x402-cardano-examples`) provides a Flask facilitator.

**Alternatives considered:**
- **Embed in gateway**: Fewer services to run, but mixes concerns (Express + Blockfrost HTTP calls + polling loops in the same process).
- **Port to TypeScript**: Consistent language with the gateway, but the Flask reference is already correct and compact (~240 lines).

**Rationale:**
- Separation of concerns: the gateway handles HTTP routing and audit; the facilitator handles blockchain interaction.
- The Flask facilitator was ported to FastAPI for consistency with the research engine (both use FastAPI, uvicorn, pydantic).
- Can be tested independently with its own pytest suite.
- Matches the original architecture where the gateway calls an external facilitator.

**Endpoints:**
| Endpoint | Purpose |
|----------|---------|
| `POST /verify` | Validate x402 header format (version, scheme, network, CBOR payload) |
| `POST /settle` | Submit signed tx to Blockfrost, return pending/settled status |
| `POST /status` | Poll UTxO outputs for settlement confirmation |
| `GET /health` | Health check |
| `GET /supported` | Advertise supported x402 schemes |

---

## ADR-004: Custom tUSDC Native Token on Preprod

**Decision:** Mint a custom "tUSDC" Cardano native token on Preprod rather than using tADA.

**Context:** Cardano Preprod has no stablecoins (unlike EVM testnets which have faucet USDC). The payment requires a native token transfer to match the x402 protocol's `asset` field semantics.

**Alternatives considered:**
- **Use tADA directly**: Simpler (no minting step), but changes the payment semantics. The x402 `accepts` field uses `asset` (policy ID) + `assetNameHex` — this structure is designed for native tokens, not ADA. Using ADA would require protocol deviations.
- **Use an existing Preprod token**: No widely-available test stablecoins exist on Preprod.

**Rationale:**
- Preserves the stablecoin payment model from the original EVM project (USDC → tUSDC).
- Cardano native tokens are first-class — no smart contract needed for simple minting. A NativeScript policy (requires buyer's signature) is sufficient.
- The minting script (`scripts/mint-test-token.ts`) can be re-run to mint more tokens.
- Policy ID and asset name hex are configurable via environment variables.

**Token specification:**
- Name: `tUSDC` (hex: `7455534443`)
- Decimals: 6 (matching real USDC)
- Minting policy: NativeScript `sig` — requires buyer's Ed25519 signature
- Initial supply: 1,000,000 tUSDC (= 1,000,000,000,000 smallest units)

---

## ADR-005: Settlement Polling Strategy

**Decision:** The gateway middleware polls the facilitator's `/status` endpoint synchronously (up to 30s) before returning the response to the buyer.

**Context:** Cardano block times are ~20 seconds (vs ~2s on Base Sepolia L2). The buyer's request must wait for on-chain settlement before the gateway calls the research engine.

**Alternatives considered:**
- **Return 202 to buyer, buyer polls**: More RESTful, but changes the agent's tool interface. The `purchase_research` tool would need polling logic, complicating the agent loop.
- **Webhook callback**: Facilitator notifies gateway when settled. Over-engineered for a demo.
- **Optimistic execution**: Call the engine immediately, settle in background. Risk: if settlement fails, the provider gave away research for free.

**Rationale:**
- Keeps the buyer-side code simple — single request-response, no polling.
- The buyer agent's axios timeout is 660s (11 minutes), far exceeding the 30s settlement poll.
- The gateway polls every 2 seconds, making ~15 attempts in the worst case.
- If settlement times out, the gateway returns 402 with an error — the buyer can retry.

**Configuration:**
- Poll interval: 2 seconds
- Poll timeout: 30 seconds
- Facilitator's internal Blockfrost poll: 1-second intervals, 20-second timeout

---

## ADR-006: Wallet Configuration — Seed Phrase vs Private Key

**Decision:** Support both 24-word BIP-39 seed phrases and raw Ed25519 private keys for wallet configuration. Seed phrase takes priority if both are set.

**Context:** Browser wallets (Lace, Eternl, Nami) only export seed phrases, not raw private keys. Our wallet generation script can produce either format.

**Rationale:**
- **Seed phrase** (recommended): Generated by browser wallets or `setup-wallets.ts`. Can be imported into Lace/Eternl to check balances and view transactions. Uses `lucid.selectWallet.fromSeed()`.
- **Raw private key**: Generated by `setup-wallets.ts --raw-keys`. Simpler for automation. Cannot be imported into browser wallets. Uses `lucid.selectWallet.fromPrivateKey()`.

**Security note:** Both values are sensitive. In production, use a vault or HSM. For this demo, they're stored in `.env` (gitignored).

---

## ADR-007: x402 Protocol Adaptation for Cardano

**Decision:** Follow the x402 Cardano protocol format from the reference implementation, with modifications for Preprod support.

**Context:** The x402 spec (`x402.org`) defines the HTTP 402 payment flow. The Cardano adaptation uses the same header structure but with Cardano-specific payload (CBOR transaction instead of EIP-3009 signature).

**Key protocol details:**

**402 Response (Payment Requirements):**
```json
{
  "x402Version": 1,
  "accepts": [{
    "scheme": "exact",
    "network": "cardano-preprod",
    "maxAmountRequired": "30000",
    "asset": "<policy_id>",
    "payTo": "<bech32_address>",
    "extra": {
      "assetNameHex": "7455534443",
      "decimals": 6
    }
  }]
}
```

**X-PAYMENT Header (base64-encoded JSON):**
```json
{
  "x402Version": 1,
  "scheme": "exact",
  "network": "cardano-preprod",
  "payload": {
    "transaction": "<base64_cbor>"
  }
}
```

**Adaptation from reference:**
- Added `"cardano-preprod"` as a valid network (reference only accepted `"cardano"` and `"cardano-mainnet"`).
- The `extra.assetNameHex` field carries the token name in hex — needed because Cardano asset "units" are `{policyId}{assetNameHex}`.
- The transaction in the payload is a **signed but unsubmitted** CBOR transaction. The buyer builds and signs it; the facilitator submits it to Blockfrost.

---

## ADR-008: Facilitator Idempotency

**Decision:** The facilitator uses SHA256 of the raw CBOR bytes as an idempotency key. If the same transaction is submitted twice, it returns the cached tx hash without resubmitting.

**Context:** Network retries or duplicate `/settle` calls could cause double-submission, wasting ADA on fees or causing Blockfrost errors.

**Implementation:**
```python
SUBMITTED: dict[str, str] = {}  # SHA256(cbor) → tx_hash
key = hashlib.sha256(raw_cbor).hexdigest()
if key in SUBMITTED:
    return cached response
```

**Limitation:** In-memory cache — lost on restart. Acceptable for a demo. Production would use Redis or a database.
