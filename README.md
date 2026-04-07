# x402 Cardano Agentic Research

An AI buyer agent that autonomously purchases premium Web3 market research from a paid HTTP provider using the **x402 payment protocol on Cardano**.

The agent hits a paywall, automatically builds and signs a Cardano transaction, and retries — all programmatically with no human intervention.

> Adapted from the [EVM-based x402-agentic-research](../x402-agentic-research) project, replacing Base Sepolia with Cardano Preprod testnet.

## Architecture

```
┌──────────────────────┐
│  Buyer Agent (TS)    │  CLI with LLM-powered tool-calling agent
│  Lucid Evolution     │  Builds & signs Cardano transactions
└──────────┬───────────┘
           │ POST /research/:tier
           │ (1) No payment → 402
           │ (2) Builds Cardano tx, signs, retries with X-PAYMENT header
           ▼
┌──────────────────────┐
│  Provider Gateway    │  Express + custom x402 Cardano middleware
│  (TS/Express)        │  SQLite audit trail
└──────────┬───────────┘
           │ Verify → Settle → Poll status
           ▼
┌──────────────────────┐
│  Facilitator         │  Verifies x402 headers
│  (Python/FastAPI)    │  Submits tx to Blockfrost
│                      │  Polls UTxO for settlement
└──────────┬───────────┘
           │ On settlement confirmed
           ▼
┌──────────────────────┐
│  Research Engine     │  LangGraph 7-node pipeline
│  (Python/FastAPI)    │  Tavily search → LLM analysis → report
└──────────────────────┘
```

### Payment Flow

1. **Buyer** sends `POST /research/pro` to Gateway
2. **Gateway** returns `402 Payment Required` with Cardano payment requirements (tUSDC amount, provider address, policy ID)
3. **Buyer** axios interceptor catches 402, builds a UTxO transaction with Lucid Evolution, signs with buyer's key, encodes CBOR to base64
4. **Buyer** retries the request with `X-PAYMENT` header containing the signed transaction
5. **Gateway** forwards to Facilitator `/verify` (checks header format) then `/settle` (submits tx to Blockfrost)
6. **Facilitator** polls Blockfrost `/txs/{hash}/utxos` until the tUSDC payment is confirmed on-chain (~20s)
7. **Gateway** calls Research Engine, returns results to Buyer

### Comparison: EVM vs Cardano

| Aspect | Original (EVM) | This Project (Cardano) |
|--------|---------------|----------------------|
| Network | Base Sepolia (L2) | Cardano Preprod |
| Token | USDC (native EIP-3009) | tUSDC (custom native token) |
| Signing | ECDSA via Viem | Ed25519 via Lucid Evolution |
| Tx model | Account-based | UTxO-based |
| Settlement | ~2s | ~20s |
| x402 SDK | `@x402/axios`, `@x402/express` | Custom interceptor + middleware |
| Facilitator | Hosted at x402.org | Self-hosted (Python/FastAPI) |
| Wallet | Raw private key only | Seed phrase or private key |

## Quick Start

### Mock Mode (no API keys needed)

```bash
make install
make demo-mock
```

### Full Setup

See [docs/setup-guide.md](docs/setup-guide.md) for complete instructions.

**Summary:**

1. Get a [Blockfrost](https://blockfrost.io) Preprod project ID
2. Generate wallets: `npx tsx scripts/setup-wallets.ts`
3. Fund buyer with tADA from the [Cardano faucet](https://docs.cardano.org/cardano-testnets/tools/faucet/)
4. Mint test token: `npx tsx scripts/mint-test-token.ts`
5. Copy values to `.env` (see `.env.example`)
6. `make dev` — start all 4 services
7. Run the buyer agent

## Commands

```bash
make install          # Install all dependencies
make dev              # Start all 4 services (facilitator, engine, gateway)
make test             # Run all tests (51 total)
make build            # Compile TypeScript
make demo-mock        # Full demo in mock mode
make demo-agent-mock  # LLM agent demo (requires GEIA_API_KEY)
```

### Buyer Agent CLI

```bash
# LLM agent mode — agent decides tier, query, dates
pnpm --filter buyer-agent buyer agent "Investigate Cardano DeFi ecosystem growth in 2025"

# Direct purchase — you specify everything
pnpm --filter buyer-agent buyer direct \
  --query "Compare yield-bearing stablecoins on Cardano" \
  --start-date 2025-10-01 \
  --end-date 2026-03-01 \
  --tier pro
```

### Setup Scripts

```bash
npx tsx scripts/setup-wallets.ts            # Generate wallets (seed phrase)
npx tsx scripts/setup-wallets.ts --raw-keys # Generate wallets (raw private key)
npx tsx scripts/mint-test-token.ts          # Mint tUSDC on Preprod
```

## Wallet Options

You can configure the buyer wallet in two ways:

| Method | Env Variable | Source | Browser wallet import? |
|--------|-------------|--------|----------------------|
| **Seed phrase** (recommended) | `BUYER_CARDANO_SEED_PHRASE` | `setup-wallets.ts` or Lace/Eternl | Yes |
| **Raw private key** | `BUYER_CARDANO_PRIVATE_KEY` | `setup-wallets.ts --raw-keys` | No |

**Using a browser wallet:** Create a wallet in [Lace](https://www.lace.io/), [Eternl](https://eternl.io/), or [Nami](https://namiwallet.io/). Switch to Preprod network. Copy the 24-word seed phrase to `BUYER_CARDANO_SEED_PHRASE` in `.env`. Fund the address from the faucet.

## Tier Pricing

| Tier | Price | tUSDC Units | Search Queries | Full Report |
|------|-------|-------------|----------------|-------------|
| basic | $0.01 | 10,000 | 8 | No |
| pro | $0.03 | 30,000 | 15 | Yes |
| deep | $0.05 | 50,000 | 25 | Yes |

## Service Ports

| Service | Port | Purpose |
|---------|------|---------|
| Facilitator | 5051 | x402 verify/settle/status |
| Research Engine | 8100 | LangGraph research pipeline |
| Provider Gateway | 8200 | Payment middleware + API |

## Project Structure

```
├── apps/
│   ├── buyer-agent/          # TypeScript CLI + LLM agent
│   │   └── src/client/
│   │       ├── cardano-client.ts   # Lucid Evolution tx builder + 402 interceptor
│   │       └── budget.ts           # Spending limits
│   └── provider-gateway/     # Express server
│       └── src/middleware/
│           └── x402-cardano.ts     # Custom Cardano payment middleware
├── services/
│   ├── facilitator/          # Python FastAPI (Blockfrost integration)
│   └── research-engine/      # Python FastAPI + LangGraph
├── scripts/
│   ├── setup-wallets.ts      # Wallet generation
│   ├── mint-test-token.ts    # tUSDC minting
│   └── demo-mock.sh          # Mock demo
└── docs/
    ├── setup-guide.md        # Full setup instructions
    └── architecture-decisions.md  # Technical design decisions
```

## Tech Stack

- **TypeScript** — Buyer agent, provider gateway
- **Python** — Facilitator, research engine
- **Lucid Evolution** — Cardano transaction building (Node.js)
- **Blockfrost** — Cardano chain access API
- **FastAPI** — Python web framework
- **Express** — Node.js web framework
- **LangGraph** — Research analysis pipeline
- **Vitest / Pytest** — Testing
