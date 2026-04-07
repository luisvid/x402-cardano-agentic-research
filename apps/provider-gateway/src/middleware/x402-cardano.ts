/**
 * Cardano x402 Payment Middleware.
 *
 * Replaces @x402/express for Cardano. Protects research endpoints
 * with per-tier pricing using tUSDC on Cardano Preprod:
 *   POST /research/basic → 10000 units ($0.01)
 *   POST /research/pro   → 30000 units ($0.03)
 *   POST /research/deep  → 50000 units ($0.05)
 *
 * Flow:
 *   1. No X-PAYMENT header → return 402 with payment requirements
 *   2. X-PAYMENT present → call facilitator /verify
 *   3. If valid → call facilitator /settle, poll /status
 *   4. If settled → next() to route handler
 */

import type { Express, Request, Response, NextFunction } from "express";
import axios from "axios";
import type { Config } from "../config.js";
import { TIER_AMOUNTS, type Tier } from "../schemas/research.js";
import { logger } from "../index.js";

const NETWORK = "cardano-preprod";
const MAX_TIMEOUT_SECONDS = 600;
const SETTLEMENT_POLL_INTERVAL_MS = 2000;
const SETTLEMENT_POLL_TIMEOUT_MS = 30000;

interface RouteConfig {
  tier: Tier;
  amount: string;
}

/** Build the 402 payment requirements response body. */
function paymentRequirements(config: Config, route: RouteConfig, resource: string) {
  return {
    x402Version: 1,
    error: "X-PAYMENT header is required",
    accepts: [
      {
        scheme: "exact",
        network: NETWORK,
        maxAmountRequired: route.amount,
        asset: config.TUSDC_POLICY_ID,
        payTo: config.PROVIDER_CARDANO_ADDRESS,
        resource,
        description: `Research tier ${route.tier} payment`,
        mimeType: "application/json",
        outputSchema: null,
        maxTimeoutSeconds: MAX_TIMEOUT_SECONDS,
        extra: {
          assetNameHex: config.TUSDC_ASSET_NAME_HEX,
          decimals: config.TUSDC_DECIMALS,
        },
      },
    ],
  };
}

/** Match a request to a tier route config. */
function matchRoute(method: string, path: string): RouteConfig | null {
  if (method !== "POST") return null;
  const match = path.match(/^\/research\/(basic|pro|deep)$/);
  if (!match) return null;
  const tier = match[1] as Tier;
  return { tier, amount: TIER_AMOUNTS[tier] };
}

/** Poll the facilitator /status endpoint until settlement or timeout. */
async function pollSettlement(
  facilitatorUrl: string,
  txHash: string,
  requirements: object,
): Promise<boolean> {
  const deadline = Date.now() + SETTLEMENT_POLL_TIMEOUT_MS;

  while (Date.now() < deadline) {
    try {
      const resp = await axios.post(`${facilitatorUrl}/status`, {
        transaction: txHash,
        payment_requirements: requirements,
      });

      if (resp.data.success === true) {
        return true;
      }
    } catch {
      // Network error — keep polling
    }

    await new Promise((r) => setTimeout(r, SETTLEMENT_POLL_INTERVAL_MS));
  }

  return false;
}

export function setupCardanoPaymentMiddleware(app: Express, config: Config): void {
  if (config.MOCK_MODE) {
    logger.info("Mock mode: Cardano x402 payment middleware DISABLED");
    return;
  }

  const facilitatorUrl = config.FACILITATOR_URL;

  app.use(async (req: Request, res: Response, next: NextFunction) => {
    const route = matchRoute(req.method, req.path);
    if (!route) {
      next();
      return;
    }

    const requirements = paymentRequirements(config, route, req.path);
    const paymentHeader = req.headers["x-payment"] as string | undefined;

    // Step 1: No payment header → return 402
    if (!paymentHeader) {
      res.status(402).json(requirements);
      return;
    }

    // Step 2: Verify the payment header with the facilitator
    try {
      const verifyResp = await axios.post(`${facilitatorUrl}/verify`, {
        x_payment_b64: paymentHeader,
        payment_requirements: requirements,
      });

      if (!verifyResp.data.isValid) {
        logger.warn(
          { reason: verifyResp.data.invalidReason },
          "Payment verification failed",
        );
        res.status(402).json({
          ...requirements,
          error: `Payment invalid: ${verifyResp.data.invalidReason}`,
        });
        return;
      }
    } catch (err) {
      logger.error({ err }, "Facilitator /verify call failed");
      res.status(502).json({ error: "Payment verification service unavailable" });
      return;
    }

    // Step 3: Settle the payment
    let txHash: string | undefined;
    try {
      const settleResp = await axios.post(`${facilitatorUrl}/settle`, {
        x_payment_b64: paymentHeader,
        payment_requirements: requirements,
      });

      const data = settleResp.data;
      txHash = data.transaction;

      if (data.success) {
        // Already settled (idempotent replay)
        logger.info({ txHash }, "Payment already settled");
      } else if (data.pending) {
        // Transaction submitted, wait for confirmation
        logger.info({ txHash }, "Payment pending, polling for settlement...");
        const settled = await pollSettlement(facilitatorUrl, txHash!, requirements);
        if (!settled) {
          logger.warn({ txHash }, "Payment settlement timed out");
          res.status(402).json({
            ...requirements,
            error: "Payment settlement timed out",
          });
          return;
        }
        logger.info({ txHash }, "Payment settled on-chain");
      } else {
        // Settlement failed
        logger.warn({ data }, "Payment settlement failed");
        res.status(402).json({
          ...requirements,
          error: `Payment settlement failed: ${data.errorReason}`,
        });
        return;
      }
    } catch (err) {
      logger.error({ err }, "Facilitator /settle call failed");
      res.status(502).json({ error: "Payment settlement service unavailable" });
      return;
    }

    // Attach tx hash to request for audit trail
    req.headers["x-payment-tx"] = txHash;
    next();
  });

  logger.info("Cardano x402 payment middleware ENABLED");
  logger.info(`  basic: ${TIER_AMOUNTS.basic} tUSDC → ${config.PROVIDER_CARDANO_ADDRESS}`);
  logger.info(`  pro:   ${TIER_AMOUNTS.pro} tUSDC → ${config.PROVIDER_CARDANO_ADDRESS}`);
  logger.info(`  deep:  ${TIER_AMOUNTS.deep} tUSDC → ${config.PROVIDER_CARDANO_ADDRESS}`);
}
