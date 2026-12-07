import {
  OPENROUTER_API_BASE,
  type ModelDescriptor,
  type ModelRequirements,
  type RouteSelectionInput,
  type RouteSelectionResult,
} from "./types.ts";

export { OPENROUTER_API_BASE };

/**
 * Curated baseline registry synced with configured server providers and common OpenRouter models.
 * Live OpenRouter `/api/v1/models` responses override and extend this baseline at runtime.
 */
export const DEFAULT_MODEL_CATALOG: ModelDescriptor[] = [
  {
    id: "openrouter/auto",
    provider: "openrouter",
    label: "OpenRouter Auto Router",
    tier: "balanced",
    capabilities: {
      streaming: true,
      toolCalling: true,
      structuredOutput: true,
      vision: true,
      reasoning: true,
      contextWindow: 128_000,
      maxOutputTokens: 16_384,
    },
    pricing: { promptPer1MUsd: 1.5, completionPer1MUsd: 6.0, isFreeTier: false },
    available: true,
    source: "curated_default",
  },
  {
    id: "anthropic/claude-sonnet-4",
    provider: "openrouter",
    label: "Claude Sonnet 4 (via OpenRouter)",
    tier: "flagship",
    capabilities: {
      streaming: true,
      toolCalling: true,
      structuredOutput: true,
      vision: true,
      reasoning: true,
      contextWindow: 200_000,
      maxOutputTokens: 16_384,
    },
    pricing: { promptPer1MUsd: 3.0, completionPer1MUsd: 15.0, isFreeTier: false },
    available: true,
    source: "curated_default",
  },
  {
    id: "deepseek/deepseek-chat",
    provider: "openrouter",
    label: "DeepSeek V3 (via OpenRouter)",
    tier: "balanced",
    capabilities: {
      streaming: true,
      toolCalling: true,
      structuredOutput: true,
      vision: false,
      reasoning: false,
      contextWindow: 64_000,
      maxOutputTokens: 8_192,
    },
    pricing: { promptPer1MUsd: 0.27, completionPer1MUsd: 1.1, isFreeTier: false },
    available: true,
    source: "curated_default",
  },
  {
    id: "qwen/qwen-2.5-coder-32b-instruct:free",
    provider: "openrouter",
    label: "Qwen 2.5 Coder 32B Free (OpenRouter)",
    tier: "fast",
    capabilities: {
      streaming: true,
      toolCalling: false,
      structuredOutput: false,
      vision: false,
      reasoning: false,
      contextWindow: 32_768,
      maxOutputTokens: 8_192,
    },
    pricing: { promptPer1MUsd: 0, completionPer1MUsd: 0, isFreeTier: true },
    available: true,
    source: "curated_default",
  },
  {
    id: "groq-gpt-120b",
    provider: "groq",
    label: "Groq · GPT-OSS 120B",
    tier: "flagship",
    capabilities: {
      streaming: true,
      toolCalling: true,
      structuredOutput: true,
      vision: false,
      reasoning: true,
      contextWindow: 128_000,
      maxOutputTokens: 8_192,
    },
    pricing: { promptPer1MUsd: 0.15, completionPer1MUsd: 0.6, isFreeTier: false },
    available: true,
    source: "curated_default",
  },
  {
    id: "groq-qwen-27b",
    provider: "groq",
    label: "Groq · Qwen3 32B",
    tier: "fast",
    capabilities: {
      streaming: true,
      toolCalling: true,
      structuredOutput: true,
      vision: false,
      reasoning: true,
      contextWindow: 128_000,
      maxOutputTokens: 16_384,
    },
    pricing: { promptPer1MUsd: 0.29, completionPer1MUsd: 0.59, isFreeTier: false },
    available: true,
    source: "curated_default",
  },
  {
    id: "gemini-flash",
    provider: "gemini",
    label: "Google · Gemini 2.5 Flash",
    tier: "balanced",
    capabilities: {
      streaming: true,
      toolCalling: true,
      structuredOutput: true,
      vision: true,
      reasoning: true,
      contextWindow: 1_000_000,
      maxOutputTokens: 8_192,
    },
    pricing: { promptPer1MUsd: 0.15, completionPer1MUsd: 0.6, isFreeTier: false },
    available: true,
    source: "curated_default",
  },
  {
    id: "gpt-4.1",
    provider: "openai",
    label: "OpenAI · GPT-4.1",
    tier: "flagship",
    capabilities: {
      streaming: true,
      toolCalling: true,
      structuredOutput: true,
      vision: true,
      reasoning: true,
      contextWindow: 1_000_000,
      maxOutputTokens: 16_384,
    },
    pricing: { promptPer1MUsd: 2.0, completionPer1MUsd: 8.0, isFreeTier: false },
    available: true,
    source: "curated_default",
  },
  {
    id: "gpt-4o-mini",
    provider: "openai",
    label: "OpenAI · GPT-4o Mini",
    tier: "fast",
    capabilities: {
      streaming: true,
      toolCalling: true,
      structuredOutput: true,
      vision: true,
      reasoning: false,
      contextWindow: 128_000,
      maxOutputTokens: 16_384,
    },
    pricing: { promptPer1MUsd: 0.15, completionPer1MUsd: 0.6, isFreeTier: false },
    available: true,
    source: "curated_default",
  },
  {
    id: "claude-sonnet-4-20250514",
    provider: "anthropic",
    label: "Anthropic · Claude Sonnet 4",
    tier: "flagship",
    capabilities: {
      streaming: true,
      toolCalling: true,
      structuredOutput: true,
      vision: true,
      reasoning: true,
      contextWindow: 200_000,
      maxOutputTokens: 16_384,
    },
    pricing: { promptPer1MUsd: 3.0, completionPer1MUsd: 15.0, isFreeTier: false },
    available: true,
    source: "curated_default",
  },
  {
    id: "claude-3-5-haiku-20241022",
    provider: "anthropic",
    label: "Anthropic · Claude 3.5 Haiku",
    tier: "fast",
    capabilities: {
      streaming: true,
      toolCalling: true,
      structuredOutput: true,
      vision: false,
      reasoning: false,
      contextWindow: 200_000,
      maxOutputTokens: 8_192,
    },
    pricing: { promptPer1MUsd: 0.8, completionPer1MUsd: 4.0, isFreeTier: false },
    available: true,
    source: "curated_default",
  },
  {
    id: "deepseek-chat",
    provider: "deepseek",
    label: "DeepSeek · DeepSeek V3",
    tier: "balanced",
    capabilities: {
      streaming: true,
      toolCalling: true,
      structuredOutput: true,
      vision: false,
      reasoning: false,
      contextWindow: 64_000,
      maxOutputTokens: 8_192,
    },
    pricing: { promptPer1MUsd: 0.27, completionPer1MUsd: 1.1, isFreeTier: false },
    available: true,
    source: "curated_default",
  },
  {
    id: "deepseek-reasoner",
    provider: "deepseek",
    label: "DeepSeek · DeepSeek R1 Reasoner",
    tier: "flagship",
    capabilities: {
      streaming: true,
      toolCalling: false,
      structuredOutput: false,
      vision: false,
      reasoning: true,
      contextWindow: 64_000,
      maxOutputTokens: 8_192,
    },
    pricing: { promptPer1MUsd: 0.55, completionPer1MUsd: 2.19, isFreeTier: false },
    available: true,
    source: "curated_default",
  },
  {
    id: "grok-3",
    provider: "xai",
    label: "xAI · Grok 3 (BYOK)",
    tier: "flagship",
    capabilities: {
      streaming: true,
      toolCalling: true,
      structuredOutput: true,
      vision: false,
      reasoning: true,
      contextWindow: 131_072,
      maxOutputTokens: 16_384,
    },
    pricing: { promptPer1MUsd: 3.0, completionPer1MUsd: 15.0, isFreeTier: false },
    available: true,
    source: "curated_default",
  },
  {
    id: "mistral-large-latest",
    provider: "mistral",
    label: "Mistral · Mistral Large",
    tier: "flagship",
    capabilities: {
      streaming: true,
      toolCalling: true,
      structuredOutput: true,
      vision: false,
      reasoning: false,
      contextWindow: 128_000,
      maxOutputTokens: 8_192,
    },
    pricing: { promptPer1MUsd: 2.0, completionPer1MUsd: 6.0, isFreeTier: false },
    available: true,
    source: "curated_default",
  },
  {
    id: "codestral-latest",
    provider: "mistral",
    label: "Mistral · Codestral",
    tier: "fast",
    capabilities: {
      streaming: true,
      toolCalling: true,
      structuredOutput: true,
      vision: false,
      reasoning: false,
      contextWindow: 256_000,
      maxOutputTokens: 8_192,
    },
    pricing: { promptPer1MUsd: 0.3, completionPer1MUsd: 0.9, isFreeTier: false },
    available: true,
    source: "curated_default",
  },
  {
    id: "meta-llama/Llama-3.3-70B-Instruct-Turbo",
    provider: "together",
    label: "Together AI · Llama 3.3 70B Turbo",
    tier: "balanced",
    capabilities: {
      streaming: true,
      toolCalling: true,
      structuredOutput: true,
      vision: false,
      reasoning: false,
      contextWindow: 128_000,
      maxOutputTokens: 8_192,
    },
    pricing: { promptPer1MUsd: 0.88, completionPer1MUsd: 0.88, isFreeTier: false },
    available: true,
    source: "curated_default",
  },
  {
    id: "accounts/fireworks/models/deepseek-v3p1",
    provider: "fireworks",
    label: "Fireworks AI · DeepSeek V3",
    tier: "flagship",
    capabilities: {
      streaming: true,
      toolCalling: true,
      structuredOutput: true,
      vision: false,
      reasoning: true,
      contextWindow: 128_000,
      maxOutputTokens: 16_384,
    },
    pricing: { promptPer1MUsd: 0.9, completionPer1MUsd: 0.9, isFreeTier: false },
    available: true,
    source: "curated_default",
  },
  {
    id: "sonar-pro",
    provider: "perplexity",
    label: "Perplexity · Sonar Pro",
    tier: "balanced",
    capabilities: {
      streaming: true,
      toolCalling: false,
      structuredOutput: false,
      vision: false,
      reasoning: true,
      contextWindow: 200_000,
      maxOutputTokens: 8_192,
    },
    pricing: { promptPer1MUsd: 3.0, completionPer1MUsd: 15.0, isFreeTier: false },
    available: true,
    source: "curated_default",
  },
  {
    id: "command-a-03-2025",
    provider: "cohere",
    label: "Cohere · Command A",
    tier: "balanced",
    capabilities: {
      streaming: true,
      toolCalling: true,
      structuredOutput: true,
      vision: false,
      reasoning: true,
      contextWindow: 256_000,
      maxOutputTokens: 8_192,
    },
    pricing: { promptPer1MUsd: 2.5, completionPer1MUsd: 10.0, isFreeTier: false },
    available: true,
    source: "curated_default",
  },
  {
    id: "custom-model",
    provider: "custom",
    label: "Custom OpenAI-Compatible Endpoint",
    tier: "balanced",
    capabilities: {
      streaming: true,
      toolCalling: true,
      structuredOutput: true,
      vision: false,
      reasoning: false,
      contextWindow: 128_000,
      maxOutputTokens: 8_192,
    },
    pricing: { promptPer1MUsd: 0, completionPer1MUsd: 0, isFreeTier: true },
    available: true,
    source: "curated_default",
  },
  {
    id: "tyc-local",
    provider: "local",
    label: "Local Workspace Utilities (Non-AI)",
    tier: "local",
    capabilities: {
      streaming: false,
      toolCalling: false,
      structuredOutput: false,
      vision: false,
      reasoning: false,
      contextWindow: 16_384,
      maxOutputTokens: 4_096,
    },
    pricing: { promptPer1MUsd: 0, completionPer1MUsd: 0, isFreeTier: true },
    available: false,
    source: "on_box",
  },
];

export function meetsCapabilities(model: ModelDescriptor, req?: ModelRequirements): boolean {
  if (!model.available) return false;
  if (!req) return true;
  if (req.requireTools && !model.capabilities.toolCalling) return false;
  if (req.requireStructuredOutput && !model.capabilities.structuredOutput) return false;
  if (req.requireVision && !model.capabilities.vision) return false;
  if (req.requireReasoning && !model.capabilities.reasoning) return false;
  if (req.minContextWindow && model.capabilities.contextWindow < req.minContextWindow) return false;
  if (req.maxPromptPer1MUsd !== undefined && model.pricing.promptPer1MUsd > req.maxPromptPer1MUsd) {
    return false;
  }
  return true;
}

const TIER_QUALITY_SCORE: Record<ModelDescriptor["tier"], number> = {
  flagship: 4,
  balanced: 3,
  fast: 2,
  local: 1,
};

function scoreCandidate(model: ModelDescriptor, input: RouteSelectionInput): number {
  const blendedCost = model.pricing.promptPer1MUsd + model.pricing.completionPer1MUsd;
  const openRouterBonus = model.provider === "openrouter" ? 5 : 0;

  if (input.mode === "budget") {
    const tierTieBreak = TIER_QUALITY_SCORE[model.tier];
    return (model.pricing.isFreeTier ? 1000 : 500 - blendedCost * 20) + tierTieBreak + openRouterBonus;
  }

  if (input.mode === "quality") {
    return (
      TIER_QUALITY_SCORE[model.tier] * 100 +
      (model.capabilities.reasoning ? 25 : 0) +
      (model.capabilities.toolCalling ? 15 : 0) +
      openRouterBonus
    );
  }

  // Smart & fallback: balance complexity vs cost
  const desiredTier =
    input.taskComplexity === "high"
      ? 4
      : input.taskComplexity === "medium"
        ? 3
        : 2;
  const tierFit = 100 - Math.abs(TIER_QUALITY_SCORE[model.tier] - desiredTier) * 25;
  const costPenalty = blendedCost * 2;
  const toolBonus = model.capabilities.toolCalling ? 15 : 0;
  return tierFit + toolBonus + openRouterBonus - costPenalty;
}

export function selectModelRoute(input: RouteSelectionInput): RouteSelectionResult {
  const configured = input.catalog.filter(
    (m) => m.provider !== "local" && input.configuredProviders.has(m.provider),
  );
  const eligible = configured.filter((m) => meetsCapabilities(m, input.requirements));
  const rejectedCount = input.catalog.length - eligible.length;

  if (eligible.length === 0) {
    return {
      primary: null,
      fallbacks: [],
      rejectedCount,
      reason: "No configured model satisfies the required capabilities.",
    };
  }

  if (input.preferredModelId && input.preferredModelId !== "tyc-local") {
    const exact = eligible.find((m) => m.id === input.preferredModelId);
    if (exact) {
      const rest = eligible
        .filter((m) => m.id !== exact.id)
        .sort((a, b) => scoreCandidate(b, input) - scoreCandidate(a, input));
      return {
        primary: exact,
        fallbacks: rest,
        rejectedCount,
        reason: `Selected preferred model ${exact.id} (${input.mode} routing).`,
      };
    }
  }

  const ranked = [...eligible].sort((a, b) => scoreCandidate(b, input) - scoreCandidate(a, input));
  return {
    primary: ranked[0],
    fallbacks: ranked.slice(1),
    rejectedCount,
    reason: `Selected ${ranked[0].id} using ${input.mode} mode for ${input.taskComplexity} complexity.`,
  };
}

export function estimateCostUsd(
  pricing: ModelDescriptor["pricing"],
  promptTokens: number,
  completionTokens: number,
): number {
  const p = Math.max(0, promptTokens) * (pricing.promptPer1MUsd / 1_000_000);
  const c = Math.max(0, completionTokens) * (pricing.completionPer1MUsd / 1_000_000);
  return Number((p + c).toFixed(8));
}
