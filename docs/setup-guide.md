# Setup Guide — x402 Cardano Research

## Prerequisites

- Node.js >= 20
- pnpm
- Python >= 3.11
- [uv](https://docs.astral.sh/uv/) (Python package manager)

## Quick Start (Mock Mode)

No external accounts needed. Just install and run:

```bash
make install
make demo-mock
```

## Full Setup (Live Mode)

### 1. Blockfrost Account

1. Go to [blockfrost.io](https://blockfrost.io) and create a free account
2. Create a new project for **Cardano Preprod** network
3. Copy the project ID (starts with `preprod_`)

### 2. Generate Wallets

**Option A: Generate with script (recommended)**

```bash
cd /path/to/x402-cardano-research
npx tsx scripts/setup-wallets.ts
```

This outputs seed phrases and addresses. Copy to `.env`:

```env
BUYER_CARDANO_SEED_PHRASE=word1 word2 word3 ... word24
PROVIDER_CARDANO_ADDRESS=addr_test1...
BLOCKFROST_PROJECT_ID=preprod_...
```

> Tip: You can import the buyer seed phrase into [Lace](https://www.lace.io/) or [Eternl](https://eternl.io/) to view balances in the browser.

**Option B: Use an existing browser wallet**

1. Install [Lace](https://www.lace.io/), [Eternl](https://eternl.io/), or [Nami](https://namiwallet.io/) in Chrome
2. Create a new wallet and switch to **Preprod** network in settings
3. Copy the wallet's **24-word recovery phrase** to `BUYER_CARDANO_SEED_PHRASE`
4. Copy the wallet's **receive address** (for reference)

**Option C: Raw private keys (advanced)**

```bash
npx tsx scripts/setup-wallets.ts --raw-keys
```

Use `BUYER_CARDANO_PRIVATE_KEY` instead of the seed phrase. These keys cannot be imported into browser wallets.

### 3. Fund Buyer Wallet

1. Go to [Cardano Testnet Faucet](https://docs.cardano.org/cardano-testnets/tools/faucet/)
2. Select **Preprod** network
3. Paste the buyer's address (shown by `setup-wallets.ts`)
4. Request test ADA — you'll receive 10,000 tADA
5. Wait ~30 seconds for confirmation

### 4. Mint tUSDC Test Token

```bash
npx tsx scripts/mint-test-token.ts
```

This mints 1,000,000 tUSDC to the buyer wallet. Copy the output to `.env`:

```env
TUSDC_POLICY_ID=abc123...
TUSDC_ASSET_NAME_HEX=7455534443
TUSDC_DECIMALS=6
```

### 5. API Keys (Optional)

For LLM agent mode:

```env
GEIA_API_KEY=your_key_here
GEIA_API_BASE=https://api.saia.ai/v1
```

For live research (not mock):

```env
TAVILY_API_KEY=your_key_here
```

### 6. Run

```bash
# Start all 4 services
make dev

# In another terminal — direct purchase
pnpm --filter buyer-agent buyer direct \
  --query "Compare Cardano DeFi yield protocols" \
  --start-date 2025-10-01 \
  --end-date 2026-03-01 \
  --tier pro

# Or LLM agent mode
pnpm --filter buyer-agent buyer agent "Investigate Cardano DeFi ecosystem growth"
```

## Service Ports

| Service | Port | URL |
|---------|------|-----|
| Facilitator | 5051 | http://localhost:5051 |
| Research Engine | 8100 | http://localhost:8100 |
| Provider Gateway | 8200 | http://localhost:8200 |

## Verification

After live setup, verify your configuration:

```bash
# Check Blockfrost connectivity
curl -H "project_id: $BLOCKFROST_PROJECT_ID" \
  https://cardano-preprod.blockfrost.io/api/v0/blocks/latest

# Check buyer wallet balance
curl -H "project_id: $BLOCKFROST_PROJECT_ID" \
  https://cardano-preprod.blockfrost.io/api/v0/addresses/$BUYER_ADDRESS

# Check facilitator health
curl http://localhost:5051/health

# Check gateway health
curl http://localhost:8200/health

# Check audit trail
curl http://localhost:8200/admin/records
```
