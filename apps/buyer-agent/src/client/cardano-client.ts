/**
 * Cardano payment client — wraps axios with automatic 402 → build tx → sign → retry.
 *
 * When a request returns 402 Payment Required, the interceptor:
 *   1. Parses Cardano payment requirements from the 402 body
 *   2. Builds a UTxO transaction with Lucid Evolution
 *   3. Signs with the buyer's Ed25519 private key
 *   4. Encodes the signed CBOR as a base64 X-PAYMENT header
 *   5. Retries the original request
 *
 * The buyer does NOT submit the transaction — the facilitator handles that.
 */

import axios, { type AxiosInstance, type AxiosError } from "axios";
import { Blockfrost, Lucid, type LucidEvolution } from "@lucid-evolution/lucid";
import type { Config } from "../config.js";
import { logger } from "../index.js";

export interface ResearchRequest {
  query: string;
  start_date: string;
  end_date: string;
  format?: string;
}

export interface ResearchResponse {
  request_id: string;
  status: "completed" | "failed" | "no_data";
  tier: string;
  summary: string | null;
  key_findings: Record<string, unknown>[] | null;
  causal_chain: Record<string, unknown> | null;
  sources: Record<string, unknown>[] | null;
  confidence: number | null;
  report_markdown: string | null;
  timings: Record<string, number> | null;
  metadata: Record<string, unknown> | null;
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.substr(i * 2, 2), 16);
  }
  return out;
}

export async function createCardanoClient(config: Config): Promise<AxiosInstance> {
  let lucid: LucidEvolution | null = null;

  // Lazy-initialize Lucid only when we actually need to sign a payment
  async function getLucid(): Promise<LucidEvolution> {
    if (lucid) return lucid;

    logger.info("Initializing Lucid Evolution for Cardano Preprod...");
    lucid = await Lucid(
      new Blockfrost(
        "https://cardano-preprod.blockfrost.io/api/v0",
        config.BLOCKFROST_PROJECT_ID,
      ),
      "Preprod",
    );

    // Load wallet: seed phrase (from browser wallet backup) or raw private key
    if (config.BUYER_CARDANO_SEED_PHRASE) {
      lucid.selectWallet.fromSeed(config.BUYER_CARDANO_SEED_PHRASE);
      logger.info("Cardano wallet loaded from seed phrase");
    } else if (config.BUYER_CARDANO_PRIVATE_KEY) {
      lucid.selectWallet.fromPrivateKey(config.BUYER_CARDANO_PRIVATE_KEY);
      logger.info("Cardano wallet loaded from private key");
    } else {
      throw new Error(
        "No wallet configured. Set BUYER_CARDANO_SEED_PHRASE or BUYER_CARDANO_PRIVATE_KEY in .env",
      );
    }

    return lucid;
  }

  const instance = axios.create({
    baseURL: config.GATEWAY_URL,
    timeout: 660_000, // 11 min — slightly longer than engine timeout
  });

  // Response interceptor: catch 402, build+sign Cardano tx, retry
  instance.interceptors.response.use(
    (response) => response,
    async (error: AxiosError) => {
      if (error.response?.status !== 402) {
        throw error;
      }

      logger.info("Received 402 Payment Required — building Cardano transaction");

      // Parse payment requirements from 402 body
      const requirements = error.response.data as {
        x402Version: number;
        accepts: Array<{
          scheme: string;
          network: string;
          maxAmountRequired: string;
          asset: string;
          payTo: string;
          extra: { assetNameHex: string; decimals: number };
        }>;
      };

      const accept = requirements.accepts[0];
      if (!accept) {
        throw new Error("No payment requirements in 402 response");
      }

      const { asset, payTo, maxAmountRequired, extra } = accept;
      const unit = asset + extra.assetNameHex;
      const amount = BigInt(maxAmountRequired);

      logger.info(
        { payTo, unit, amount: amount.toString() },
        "Payment requirements parsed",
      );

      // Build and sign the Cardano transaction
      const l = await getLucid();

      const tx = await l
        .newTx()
        .pay.ToAddress(payTo, { [unit]: amount })
        .complete();

      const signed = await tx.sign.withWallet().complete();

      // Get CBOR hex and convert to base64
      const cborHex = signed.toCBOR();
      const cborBytes = hexToBytes(cborHex);
      const txBase64 = Buffer.from(cborBytes).toString("base64");

      // Construct X-PAYMENT header
      const header = {
        x402Version: 1,
        scheme: "exact",
        network: accept.network,
        payload: { transaction: txBase64 },
      };
      const headerB64 = Buffer.from(JSON.stringify(header)).toString("base64");

      logger.info("Transaction signed, retrying with X-PAYMENT header");

      // Retry the original request with payment
      const originalRequest = error.config!;
      originalRequest.headers["X-PAYMENT"] = headerB64;

      // Prevent infinite retry loop
      if ((originalRequest as { _x402Retry?: boolean })._x402Retry) {
        throw new Error("Payment retry failed — already retried once");
      }
      (originalRequest as { _x402Retry?: boolean })._x402Retry = true;

      return axios(originalRequest);
    },
  );

  logger.info(
    { gateway: config.GATEWAY_URL },
    "Cardano payment client initialized",
  );

  return instance;
}

export async function purchaseResearch(
  client: AxiosInstance,
  tier: string,
  request: ResearchRequest,
): Promise<ResearchResponse> {
  logger.info({ tier, query: request.query }, "Sending research request");

  const response = await client.post<ResearchResponse>(
    `/research/${tier}`,
    request,
  );

  logger.info(
    { tier, status: response.data.status, requestId: response.data.request_id },
    "Research response received",
  );

  return response.data;
}
