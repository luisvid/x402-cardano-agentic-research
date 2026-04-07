/**
 * Mint tUSDC test token on Cardano Preprod.
 *
 * HOW CARDANO NATIVE TOKENS WORK
 * ================================
 * Unlike Ethereum where tokens require a smart contract (ERC-20), Cardano
 * treats custom tokens as "native assets" — they live on the ledger alongside
 * ADA, with no smart contract needed for basic minting and transfers.
 *
 * Every native token is identified by two parts:
 *   1. Policy ID  — a hash of the "minting policy" script that controls who
 *                    can mint/burn this token. Think of it as the token's
 *                    unique contract address.
 *   2. Asset Name — a human-readable label (e.g. "tUSDC") encoded in hex.
 *                    Multiple tokens can share the same policy ID but have
 *                    different asset names.
 *
 * Together, `policyId + assetNameHex` forms the "unit" — the full token
 * identifier used in transactions and queries (similar to ERC-20 contract
 * address on Ethereum).
 *
 * MINTING POLICY
 * ==============
 * A minting policy defines the rules for who can create new tokens.
 * Cardano supports two types:
 *
 *   - NativeScript policies: Simple rules like "requires signature from key X"
 *     or "can only mint before slot Y". No Plutus smart contract needed.
 *
 *   - Plutus script policies: Full smart contract logic (like Solidity).
 *     Needed for complex rules (e.g. "only mint if oracle price > X").
 *
 * We use a NativeScript "sig" policy — the simplest kind. It says:
 *   "To mint or burn this token, the transaction must be signed by the buyer's key."
 *
 * This means:
 *   - Only the buyer can mint more tUSDC (by running this script again)
 *   - Only the buyer can burn tUSDC
 *   - Anyone can TRANSFER tUSDC (transfers don't invoke the minting policy)
 *   - The policy ID is deterministic: same key → same policy ID every time
 *
 * WHY MINT A CUSTOM TOKEN?
 * ========================
 * Cardano Preprod testnet has no stablecoins (unlike EVM testnets which have
 * faucet USDC). The x402 payment protocol needs a token with:
 *   - A policy ID (used in the x402 "asset" field)
 *   - An asset name hex (used in the x402 "extra.assetNameHex" field)
 *   - Known decimals (6, matching real USDC)
 * So we mint our own "tUSDC" to simulate stablecoin payments.
 *
 * TRANSACTION STRUCTURE
 * =====================
 * The minting transaction does three things in a single tx:
 *   1. mintAssets()       — Creates new tokens (increases total supply)
 *   2. attach.MintingPolicy() — Proves we're authorized to mint (attaches the policy script)
 *   3. pay.ToAddress()    — Sends the newly minted tokens to the buyer's address
 *
 * Lucid handles the rest automatically:
 *   - Selects UTxOs from the buyer's wallet to cover the ~0.2 ADA tx fee
 *   - Calculates min-ADA required (native tokens must be bundled with some ADA)
 *   - Builds change output back to buyer
 *   - Balances the transaction
 *
 * After signing and submitting, the tokens appear in the buyer's wallet and
 * can be sent to the provider as x402 payments.
 *
 * Prerequisites:
 *   - BLOCKFROST_PROJECT_ID in .env (Preprod project)
 *   - BUYER_CARDANO_SEED_PHRASE or BUYER_CARDANO_PRIVATE_KEY in .env
 *   - Buyer address funded with >= 10 tADA from the faucet
 *
 * Usage: npx tsx scripts/mint-test-token.ts
 */

import { config } from "dotenv";
import {
  Blockfrost,
  getAddressDetails,
  Lucid,
  mintingPolicyToId,
  scriptFromNative,
  toPublicKey,
} from "@lucid-evolution/lucid";
import type { Native } from "@lucid-evolution/lucid";

// Load .env from both possible locations (monorepo apps/ or project root)
config({ path: "../../.env" });
config({ path: ".env" });

const BLOCKFROST_PROJECT_ID = process.env.BLOCKFROST_PROJECT_ID;
const BUYER_SEED_PHRASE = process.env.BUYER_CARDANO_SEED_PHRASE;
const BUYER_PRIVATE_KEY = process.env.BUYER_CARDANO_PRIVATE_KEY;

if (!BLOCKFROST_PROJECT_ID) {
  console.error("Error: BLOCKFROST_PROJECT_ID not set in .env");
  process.exit(1);
}
if (!BUYER_SEED_PHRASE && !BUYER_PRIVATE_KEY) {
  console.error("Error: Set BUYER_CARDANO_SEED_PHRASE or BUYER_CARDANO_PRIVATE_KEY in .env");
  process.exit(1);
}

// Token configuration
// "tUSDC" → hex "7455534443". This hex value goes into the x402 protocol's
// extra.assetNameHex field so the facilitator can identify the token.
const ASSET_NAME = "tUSDC";
const ASSET_NAME_HEX = Buffer.from(ASSET_NAME).toString("hex");

// 1,000,000 tUSDC with 6 decimal places = 1,000,000 * 10^6 = 1,000,000,000,000 smallest units.
// This is like minting 1M USDC where 1 USDC = 1,000,000 micro-units.
// At $0.03/request (pro tier = 30,000 units), this gives ~33,333 purchases.
const MINT_AMOUNT = 1_000_000_000_000n;

async function main() {
  // ─── Step 1: Connect to Cardano Preprod via Blockfrost ───
  // Blockfrost is a hosted API that gives us access to the Cardano blockchain
  // without running our own node. Lucid uses it to query UTxOs, submit txs, etc.
  console.log("Connecting to Cardano Preprod via Blockfrost...");

  const lucid = await Lucid(
    new Blockfrost(
      "https://cardano-preprod.blockfrost.io/api/v0",
      BLOCKFROST_PROJECT_ID,
    ),
    "Preprod",
  );

  // ─── Step 2: Load the buyer's wallet ───
  // Seed phrase (BIP-39 mnemonic) is preferred because it's compatible with
  // browser wallets. Raw private key is an alternative for automation.
  // Lucid needs the wallet to: (a) find UTxOs to pay the tx fee, (b) sign the tx.
  if (BUYER_SEED_PHRASE) {
    lucid.selectWallet.fromSeed(BUYER_SEED_PHRASE);
    console.log("Wallet loaded from seed phrase");
  } else {
    lucid.selectWallet.fromPrivateKey(BUYER_PRIVATE_KEY!);
    console.log("Wallet loaded from private key");
  }
  const buyerAddress = await lucid.wallet().address();
  console.log(`Buyer address: ${buyerAddress}`);

  // ─── Step 3: Create the minting policy ───
  // Extract the buyer's payment key hash from their address. On Cardano, every
  // address encodes a credential (key hash or script hash). We use this key hash
  // to build a NativeScript that says "only this key can mint".
  const addressDetails = getAddressDetails(buyerAddress);
  const keyHash = addressDetails.paymentCredential?.hash;
  if (!keyHash) {
    console.error("Error: Could not derive key hash from buyer address");
    process.exit(1);
  }

  // NativeScript "sig" policy: the simplest minting policy possible.
  // It requires exactly one thing: the transaction must be signed by `keyHash`.
  // No time locks, no multi-sig, no Plutus scripts.
  // Because the policy is deterministic (derived from keyHash), running this
  // script again with the same wallet produces the same policy ID — so you
  // can mint more tokens to the same policy later.
  const mintingPolicyNative: Native = {
    type: "sig",
    keyHash: keyHash,
  };

  // Convert the NativeScript to a format Lucid can attach to transactions
  const mintingPolicy = scriptFromNative(mintingPolicyNative);

  // The policy ID is the Blake2b-224 hash of the serialized policy script.
  // This is what identifies our token on-chain (like a contract address on EVM).
  const policyId = mintingPolicyToId(mintingPolicy);

  // The full "unit" = policyId + assetNameHex. This is how Cardano identifies
  // a specific token. Every Blockfrost query and Lucid transaction uses this format.
  // Example: "abc123...7455534443" where abc123... is the policy and 7455534443 is "tUSDC" in hex.
  const unit = policyId + ASSET_NAME_HEX;

  console.log(`\nMinting Policy:`);
  console.log(`  Policy ID: ${policyId}`);
  console.log(`  Asset Name: ${ASSET_NAME}`);
  console.log(`  Asset Name Hex: ${ASSET_NAME_HEX}`);
  console.log(`  Unit: ${unit}`);
  console.log(`  Amount: ${MINT_AMOUNT} (smallest units)`);
  console.log(`  = ${Number(MINT_AMOUNT) / 1_000_000} tUSDC`);

  // ─── Step 4: Build the minting transaction ───
  // A Cardano transaction is built declaratively — we say WHAT we want, and
  // Lucid figures out HOW (UTxO selection, fee calculation, change output).
  //
  // Three things happen in this tx:
  //   .mintAssets()           — Tells the ledger "create this many new tokens"
  //   .attach.MintingPolicy() — Attaches the policy script to prove we're allowed to mint
  //   .pay.ToAddress()        — Sends the minted tokens to our own address
  //
  // Why pay.ToAddress to ourselves? Minting creates tokens "out of thin air",
  // but they must go somewhere. Without an explicit output, Lucid would put
  // them in the change output anyway, but being explicit is clearer.
  //
  // Note: On Cardano, native tokens must always be bundled with a minimum
  // amount of ADA (~1.5 ADA). Lucid calculates this automatically. This is
  // why the buyer needs tADA from the faucet before minting.
  console.log(`\nBuilding transaction...`);

  const tx = await lucid
    .newTx()
    .mintAssets({ [unit]: MINT_AMOUNT })
    .attach.MintingPolicy(mintingPolicy)
    .pay.ToAddress(buyerAddress, { [unit]: MINT_AMOUNT })
    .complete();

  // ─── Step 5: Sign the transaction ───
  // The wallet signs the tx with the buyer's Ed25519 private key.
  // This satisfies TWO requirements:
  //   1. The minting policy (NativeScript "sig") — proves we own the key that controls minting
  //   2. Spending the UTxO inputs — proves we own the ADA used to pay the tx fee
  console.log("Signing transaction...");
  const signed = await tx.sign.withWallet().complete();

  // ─── Step 6: Submit to the Cardano network ───
  // Lucid sends the signed CBOR transaction to Blockfrost, which broadcasts it
  // to the Cardano network. Blockfrost returns the transaction hash immediately
  // (the tx is in the mempool but not yet confirmed in a block).
  console.log("Submitting transaction...");
  const txHash = await signed.submit();

  console.log(`\nTransaction submitted: ${txHash}`);
  console.log(`Explorer: https://preprod.cardanoscan.io/transaction/${txHash}`);

  // ─── Step 7: Wait for on-chain confirmation ───
  // Cardano blocks are produced every ~20 seconds. We poll Blockfrost until
  // the tx appears in a block. The 3000ms parameter is the poll interval.
  console.log(`\nWaiting for confirmation...`);
  const confirmed = await lucid.awaitTx(txHash, 3000);

  if (confirmed) {
    console.log("Transaction confirmed!");
  } else {
    console.log(
      "Transaction may still be pending — check the explorer link above.",
    );
  }

  // ─── Output: env vars needed by the rest of the project ───
  // These values configure the provider gateway (what token to accept) and
  // the buyer agent (what token to send). All services reference the same
  // policy ID + asset name to identify tUSDC in x402 payment headers.
  console.log(`\n=== Add to .env ===`);
  console.log(`TUSDC_POLICY_ID=${policyId}`);
  console.log(`TUSDC_ASSET_NAME_HEX=${ASSET_NAME_HEX}`);
  console.log(`TUSDC_DECIMALS=6`);
}

main().catch((err) => {
  console.error("Minting failed:", err);
  process.exit(1);
});
