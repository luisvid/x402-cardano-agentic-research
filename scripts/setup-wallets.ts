/**
 * Generate buyer and provider Cardano wallets for Preprod testnet.
 *
 * Usage:
 *   npx tsx scripts/setup-wallets.ts              # Generate with seed phrases (recommended)
 *   npx tsx scripts/setup-wallets.ts --raw-keys   # Generate with raw private keys only
 *
 * Seed phrase mode is recommended — you can import the wallets into
 * browser extensions like Lace, Eternl, or Nami to check balances.
 */

import {
  CML,
  generatePrivateKey,
  generateSeedPhrase,
  toPublicKey,
  walletFromSeed,
} from "@lucid-evolution/lucid";

function deriveAddressFromKey(privateKey: string): string {
  const pubKey = toPublicKey(privateKey);
  const pubKeyObj = CML.PublicKey.from_bech32(pubKey);
  const keyHash = pubKeyObj.hash();
  const credential = CML.Credential.new_pub_key(keyHash);
  const addr = CML.EnterpriseAddress.new(0, credential);
  return addr.to_address().to_bech32();
}

function deriveAddressFromSeed(seed: string): string {
  // walletFromSeed derives keys but always produces mainnet addresses,
  // so we reconstruct as a testnet Base address (addr_test1q...) to match
  // browser wallets like Lace, Eternl, and Nami on Preprod.
  const wallet = walletFromSeed(seed, { networkId: 0, addressType: "Base" });
  const addr = CML.Address.from_bech32(wallet.address);
  const baseAddr = CML.BaseAddress.from_address(addr);
  if (!baseAddr) throw new Error("Failed to parse base address from seed");
  const testnetAddr = CML.BaseAddress.new(0, baseAddr.payment(), baseAddr.stake());
  return testnetAddr.to_address().to_bech32();
}

const rawKeysMode = process.argv.includes("--raw-keys");

async function main() {
  if (rawKeysMode) {
    // Raw key mode — simple but can't be imported into browser wallets
    const buyerKey = generatePrivateKey();
    const buyerAddr = deriveAddressFromKey(buyerKey);
    const providerKey = generatePrivateKey();
    const providerAddr = deriveAddressFromKey(providerKey);

    console.log("=== Buyer Wallet (raw key) ===");
    console.log(`BUYER_CARDANO_PRIVATE_KEY=${buyerKey}`);
    console.log(`Buyer Address: ${buyerAddr}`);
    console.log();
    console.log("=== Provider Wallet (raw key) ===");
    console.log(`Provider Private Key: ${providerKey}`);
    console.log(`PROVIDER_CARDANO_ADDRESS=${providerAddr}`);
  } else {
    // Seed phrase mode — can be imported into Lace, Eternl, Nami, etc.
    const buyerSeed = generateSeedPhrase();
    const buyerAddr = deriveAddressFromSeed(buyerSeed);
    const providerSeed = generateSeedPhrase();
    const providerAddr = deriveAddressFromSeed(providerSeed);

    console.log("=== Buyer Wallet (seed phrase) ===");
    console.log(`BUYER_CARDANO_SEED_PHRASE=${buyerSeed}`);
    console.log(`Buyer Address: ${buyerAddr}`);
    console.log();
    console.log("  Tip: Import this seed phrase into Lace or Eternl");
    console.log("  to view balances and transactions in the browser.");
    console.log();
    console.log("=== Provider Wallet (seed phrase) ===");
    console.log(`Provider Seed Phrase: ${providerSeed}`);
    console.log(`PROVIDER_CARDANO_ADDRESS=${providerAddr}`);
  }

  console.log();
  console.log("=== Next Steps ===");
  console.log("1. Copy the values above into your .env file");
  console.log("2. Fund the buyer address with tADA from:");
  console.log("   https://docs.cardano.org/cardano-testnets/tools/faucet/");
  console.log("3. Run: npx tsx scripts/mint-test-token.ts");
}

main().catch(console.error);
