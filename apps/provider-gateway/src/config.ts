import { z } from "zod";

const envSchema = z.object({
  PORT: z.coerce.number().default(8200),
  RESEARCH_ENGINE_URL: z.string().default("http://localhost:8100"),
  FACILITATOR_URL: z.string().default("http://localhost:5051"),
  PROVIDER_CARDANO_ADDRESS: z.string().default("addr_test1qz0000000000000000000000000000000000000000000000000000"),
  TUSDC_POLICY_ID: z.string().default(""),
  TUSDC_ASSET_NAME_HEX: z.string().default("7455534443"),
  TUSDC_DECIMALS: z.coerce.number().default(6),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
  MOCK_MODE: z
    .string()
    .transform((v) => v === "true")
    .default("false"),
});

export type Config = z.infer<typeof envSchema>;

export function loadConfig(): Config {
  return envSchema.parse(process.env);
}
