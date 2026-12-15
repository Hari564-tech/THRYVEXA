import { z } from "zod";
import { FallbackPolicySchema, type FallbackPolicy } from "../shared/contracts.ts";

export { FallbackPolicySchema, type FallbackPolicy };

export const OPENROUTER_API_BASE = "https://openrouter.ai/api/v1";

export const ModelProviderIdSchema = z.enum([
  "ollama",
  "openrouter",
  "groq",
  "gemini",
  "openai",
  "anthropic",
  "deepseek",
  "xai",
  "mistral",
  "together",
  "fireworks",
  "perplexity",
  "cohere",
  "custom",
]);

export type ModelProviderId = z.infer<typeof ModelProviderIdSchema>;

export const RoutingModeSchema = z.enum([
  "smart",
  "expert",
  "budget",
  "quality",
  "fallback",
]);

export type RoutingMode = z.infer<typeof RoutingModeSchema>;

export interface CustomProviderEndpointConfig {
  id: string;
  label: string;
  baseUrl: string;
  defaultModel: string;
  apiKey?: string;
  maskedKey?: string;
  status?: "connected" | "configured" | "error" | "not_configured";
  note?: string;
}

export type GatewayStreamChunk =
  | { type: "delta"; text: string }
  | { type: "reasoning"; text: string }
  | {
      type: "usage";
      promptTokens: number;
      completionTokens: number;
      totalTokens: number;
      source: "provider" | "estimated";
    }
  | { type: "meta"; provider: string; model: string; fallbackFrom?: string };

export const ModelCapabilitiesSchema = z.object({
  streaming: z.boolean(),
  toolCalling: z.boolean(),
  structuredOutput: z.boolean(),
  vision: z.boolean(),
  reasoning: z.boolean(),
  contextWindow: z.number().int().positive(),
  maxOutputTokens: z.number().int().positive(),
});

export type ModelCapabilities = z.infer<typeof ModelCapabilitiesSchema>;

export const ModelPricingSchema = z.object({
  promptPer1MUsd: z.number().nonnegative(),
  completionPer1MUsd: z.number().nonnegative(),
  isFreeTier: z.boolean().default(false),
});

export type ModelPricing = z.infer<typeof ModelPricingSchema>;

export const ModelDescriptorSchema = z.object({
  id: z.string().min(1),
  provider: ModelProviderIdSchema,
  label: z.string().min(1),
  tier: z.enum(["flagship", "balanced", "fast", "local"]),
  capabilities: ModelCapabilitiesSchema,
  pricing: ModelPricingSchema,
  available: z.boolean().default(true),
  source: z.enum(["ollama_live", "openrouter_live", "curated_default", "on_box"]).default("curated_default"),
});

export type ModelDescriptor = z.infer<typeof ModelDescriptorSchema>;

export interface ModelRequirements {
  requireTools?: boolean;
  requireStructuredOutput?: boolean;
  requireVision?: boolean;
  requireReasoning?: boolean;
  minContextWindow?: number;
  maxPromptPer1MUsd?: number;
}

export interface RouteSelectionInput {
  mode: RoutingMode;
  preferredModelId?: string;
  taskComplexity: "low" | "medium" | "high";
  configuredProviders: ReadonlySet<ModelProviderId>;
  requirements?: ModelRequirements;
  catalog: readonly ModelDescriptor[];
}

export interface RouteSelectionResult {
  primary: ModelDescriptor | null;
  fallbacks: ModelDescriptor[];
  rejectedCount: number;
  reason: string;
}

export interface ProviderAdapter {
  readonly provider: ModelProviderId;
  readonly baseUrl: string;
  testConnection: (apiKey: string) => Promise<{ ok: boolean; modelCount?: number; error?: string }>;
  listModels?: (apiKey: string) => Promise<ModelDescriptor[]>;
}
