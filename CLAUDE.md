# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What This Project Is

A demo showcasing an AI buyer agent purchasing premium Web3 market research from a paid HTTP provider using the **x402 payment protocol on Cardano**. The agent hits a paywall, automatically builds and signs a Cardano transaction, and retries — all programmatically with no human intervention.

This is a Cardano adaptation of the original EVM-based x402-agentic-research project.

## Architecture

Four services in a pnpm monorepo + Python services:

- **Buyer Agent** (`apps/buyer-agent/`) — TypeScript CLI using OpenAI-compatible tool-calling (via GEIA) to orchestrate tier selection, budget checks, and research purchases. Uses Lucid Evolution for Cardano transaction building and a custom axios 402 interceptor.
- **Provider Gateway** (`apps/provider-gateway/`) — Express server with custom Cardano x402 payment middleware protecting `/research/:tier` endpoints. Records all requests in SQLite audit trail. Proxies to the research engine.
- **Facilitator** (`services/facilitator/`) — Python FastAPI service that verifies x402 payment headers, submits signed Cardano transactions to Blockfrost, and polls UTxO outputs for settlement confirmation.
- **Research Engine** (`services/research-engine/`) — Python FastAPI + LangGraph 7-node pipeline: context parsing → query generation → Tavily search → correlation → scoring → LLM analysis → report generation.

**Payment flow:** Buyer → Gateway (402) → Buyer builds+signs Cardano tx → Gateway forwards to Facilitator (verify → settle) → Facilitator submits tx to Blockfrost → Polls UTxO for settlement → Gateway calls Engine → Response returned. Network: Cardano Preprod (tUSDC native token).

## Common Commands

```bash
make install          # pnpm install + uv sync for both Python services
make dev              # Start all 4 services (facilitator 5051, engine 8100, gateway 8200)
make test             # All tests: vitest (Node) + pytest (Python)
make lint             # ESLint + ruff
make build            # tsc in each app
make demo-mock        # Full demo in mock mode (no API keys needed)
make demo-agent-mock  # LLM agent demo (requires GEIA_API_KEY)
```

### Running individual tests

```bash
pnpm --filter buyer-agent test              # 14 vitest tests
pnpm --filter provider-gateway test         # 11 vitest tests
cd services/facilitator && uv run python -m pytest    # 10 pytest tests
cd services/research-engine && uv run python -m pytest # 16 pytest tests
```

### Using the buyer agent CLI

```bash
# LLM agent mode (agent decides tier, query, dates)
pnpm --filter buyer-agent buyer agent "Investigate why Ethena USDe TVL dropped in Q4 2025"

# Direct purchase mode (you specify everything)
pnpm --filter buyer-agent buyer direct --query "Compare yield stablecoins" --start-date 2025-10-01 --end-date 2026-03-01 --tier pro
```

### Wallet setup scripts

```bash
npx tsx scripts/setup-wallets.ts              # Generate wallets with seed phrases (importable into Lace/Eternl)
npx tsx scripts/setup-wallets.ts --raw-keys   # Generate wallets with raw private keys only
npx tsx scripts/mint-test-token.ts            # Mint tUSDC test token on Preprod
```

## Environment Variables

Loaded from root `.env` file. Node apps use `dotenv` (configured to read `../../.env`). Python uses `python-dotenv`.

Key variables: `BLOCKFROST_PROJECT_ID`, `BUYER_CARDANO_SEED_PHRASE` (or `BUYER_CARDANO_PRIVATE_KEY`), `PROVIDER_CARDANO_ADDRESS`, `TUSDC_POLICY_ID`, `TUSDC_ASSET_NAME_HEX`, `TUSDC_DECIMALS`, `FACILITATOR_URL`, `GEIA_API_KEY`, `GEIA_API_BASE`, `TAVILY_API_KEY`, `MOCK_MODE`, `BUYER_LLM_MODEL`, `PROVIDER_LLM_MODEL`.

Wallet config: Set `BUYER_CARDANO_SEED_PHRASE` (24-word mnemonic, from Lace/Eternl or `setup-wallets.ts`) OR `BUYER_CARDANO_PRIVATE_KEY` (raw Ed25519 key, from `setup-wallets.ts --raw-keys`). Seed phrase takes priority if both are set.

## Tier Pricing

| Tier | Price (USD) | tUSDC units | Queries | Report | Causal Chain |
|------|-------------|-------------|---------|--------|-------------|
| basic | $0.01 | 10000 | 8 | No | No |
| pro | $0.03 | 30000 | 15 | Yes | Yes |
| deep | $0.05 | 50000 | 25 | Yes | Yes |

## Key Implementation Details

- **Blockchain:** Cardano Preprod testnet. Payment token is a custom-minted tUSDC native token.
- **LLM provider:** GEIA (OpenAI-compatible API at `api.saia.ai/v1`). Both Node (OpenAI SDK) and Python (LangChain ChatOpenAI) use it.
- **Cardano SDK:** Lucid Evolution (`@lucid-evolution/lucid`) for server-side transaction building and Ed25519 signing in Node.js.
- **Chain access:** Blockfrost API (Preprod). Free tier: 50k requests/day.
- **Agent loop:** `research-agent.ts` runs up to 10 tool-calling turns. Tools: `list_tiers`, `check_budget`, `purchase_research`.
- **Budget tracker:** In-memory daily + per-request limits. Resets on restart.
- **x402 interceptor:** Custom axios response interceptor in `cardano-client.ts` catches 402, builds Cardano tx with Lucid, signs, encodes to base64 CBOR in X-PAYMENT header, retries.
- **Facilitator:** Self-hosted Python/FastAPI service. Verifies x402 headers, submits tx to Blockfrost, polls `/txs/{hash}/utxos` for settlement. Idempotency via SHA256 cache.
- **Settlement latency:** Cardano blocks ~20s. Gateway middleware polls facilitator `/status` every 2s, timeout 30s.
- **Mock mode:** Set `MOCK_MODE=true` for deterministic responses without API keys or funded wallet. Gateway skips payment middleware, engine returns mock data.
- **Retry logic:** Gateway → Engine has 3 attempts with exponential backoff. Only retries 5xx/network errors.
- **Audit store:** SQLite at `data/audit.db`, viewable via `GET /admin/records`.
- **libsodium fix:** pnpm postinstall script (`scripts/fix-libsodium.cjs`) creates a symlink for ESM compatibility.
