import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Express } from "express";

// Mock logger
vi.mock("../index.js", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { setupCardanoPaymentMiddleware } from "../middleware/x402-cardano.js";

function createMockApp(): Express {
  const handlers: Array<(...args: unknown[]) => void> = [];
  return {
    use: vi.fn((handler: (...args: unknown[]) => void) => handlers.push(handler)),
  } as unknown as Express;
}

function createMockConfig(overrides: Record<string, unknown> = {}) {
  return {
    PORT: 8200,
    RESEARCH_ENGINE_URL: "http://localhost:8100",
    FACILITATOR_URL: "http://localhost:5051",
    PROVIDER_CARDANO_ADDRESS: "addr_test1_provider",
    TUSDC_POLICY_ID: "abc123policy",
    TUSDC_ASSET_NAME_HEX: "7455534443",
    TUSDC_DECIMALS: 6,
    LOG_LEVEL: "info" as const,
    MOCK_MODE: false,
    ...overrides,
  };
}

describe("Cardano x402 payment middleware", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("skips middleware in mock mode", () => {
    const app = createMockApp();
    const config = createMockConfig({ MOCK_MODE: true });

    setupCardanoPaymentMiddleware(app, config);

    expect(app.use).not.toHaveBeenCalled();
  });

  it("registers middleware when not in mock mode", () => {
    const app = createMockApp();
    const config = createMockConfig();

    setupCardanoPaymentMiddleware(app, config);

    expect(app.use).toHaveBeenCalledOnce();
  });

  it("middleware function handles requests", async () => {
    const app = createMockApp();
    const config = createMockConfig();

    setupCardanoPaymentMiddleware(app, config);

    // Get the registered middleware function
    const middleware = vi.mocked(app.use).mock.calls[0][0] as unknown as (
      req: { method: string; path: string; headers: Record<string, string> },
      res: { status: (code: number) => { json: (body: unknown) => void } },
      next: () => void,
    ) => Promise<void>;

    // Test: non-research route passes through
    let nextCalled = false;
    await middleware(
      { method: "GET", path: "/health", headers: {} },
      { status: () => ({ json: () => {} }) },
      () => { nextCalled = true; },
    );
    expect(nextCalled).toBe(true);

    // Test: research route without payment returns 402
    let statusCode = 0;
    let responseBody: unknown;
    await middleware(
      { method: "POST", path: "/research/pro", headers: {} },
      {
        status: (code: number) => ({
          json: (body: unknown) => { statusCode = code; responseBody = body; },
        }),
      },
      () => {},
    );
    expect(statusCode).toBe(402);
    const body = responseBody as { x402Version: number; accepts: Array<{ network: string; asset: string; maxAmountRequired: string; payTo: string }> };
    expect(body.x402Version).toBe(1);
    expect(body.accepts[0].network).toBe("cardano-preprod");
    expect(body.accepts[0].asset).toBe("abc123policy");
    expect(body.accepts[0].maxAmountRequired).toBe("30000");
    expect(body.accepts[0].payTo).toBe("addr_test1_provider");
  });

  it("returns correct amounts per tier", async () => {
    const app = createMockApp();
    const config = createMockConfig();

    setupCardanoPaymentMiddleware(app, config);

    const middleware = vi.mocked(app.use).mock.calls[0][0] as unknown as (
      req: { method: string; path: string; headers: Record<string, string> },
      res: { status: (code: number) => { json: (body: unknown) => void } },
      next: () => void,
    ) => Promise<void>;

    const tiers = [
      { path: "/research/basic", expected: "10000" },
      { path: "/research/pro", expected: "30000" },
      { path: "/research/deep", expected: "50000" },
    ];

    for (const { path, expected } of tiers) {
      let responseBody: unknown;
      await middleware(
        { method: "POST", path, headers: {} },
        { status: () => ({ json: (body: unknown) => { responseBody = body; } }) },
        () => {},
      );
      const body = responseBody as { accepts: Array<{ maxAmountRequired: string }> };
      expect(body.accepts[0].maxAmountRequired).toBe(expected);
    }
  });
});
