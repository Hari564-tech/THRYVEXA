import { env } from "@/lib/env.server";
import type { CloudProviderName, GatewayKeys } from "@/modules/model-gateway/executor.server";
import { buildOpenRouterHeaders } from "@/modules/model-gateway/openrouter.server";
import { OPENROUTER_API_BASE, type RoutingMode } from "@/modules/model-gateway/types";

export type LlmProviderName = CloudProviderName | "ollama";

export type ProviderConnectionStatus =
  | "not_configured"
  | "configured"
  | "connected"
  | "auth_failed"
  | "rate_limited"
  | "unavailable";

export type LlmRoute = {
  provider: LlmProviderName;
  url: string;
  apiKey: string;
  model: string;
  headers?: Record<string, string>;
};

export interface ResolveLlmOptions {
  openrouterKey?: string;
  routingMode?: RoutingMode;
}

function key(name: string) {
  return env(name) ?? "";
}

function isOpenRouterModelSlug(modelId: string) {
  return (
    modelId.startsWith("openrouter/") ||
    modelId.includes("/") ||
    modelId.endsWith(":free")
  );
}

/**
 * Cloud LLM Routing: OpenRouter BYOK (user key / session) + Groq (Primary) + Gemini (Secondary).
 * XAI is completely disabled per project configuration ("DONT USE XAI").
 * Keys stay ephemeral/server-side and are never persisted in DB or returned to clients.
 */
export function resolveLlm(requestedModel: string, options?: ResolveLlmOptions): LlmRoute | null {
  const rawModel = (requestedModel || "").trim();
  const modelId = rawModel.toLowerCase();

  const openrouter = options?.openrouterKey?.trim() || key("OPENROUTER_API_KEY");
  const groq = key("GROQ_API_KEY");
  const gemini = key("GEMINI_API_KEY");

  // Explicit OpenRouter model slug or budget/smart preference when BYOK OpenRouter key is configured
  if (openrouter && (isOpenRouterModelSlug(rawModel) || options?.routingMode === "budget")) {
    const targetSlug = isOpenRouterModelSlug(rawModel)
      ? rawModel
      : options?.routingMode === "budget"
        ? "qwen/qwen-2.5-coder-32b-instruct:free"
        : "openrouter/auto";
    return {
      provider: "openrouter",
      url: `${OPENROUTER_API_BASE}/chat/completions`,
      apiKey: openrouter,
      model: targetSlug,
      headers: {
        "Content-Type": "application/json",
        ...buildOpenRouterHeaders(openrouter),
      },
    };
  }

  // If Gemini model is explicitly requested
  if (modelId.includes("gemini") && gemini) {
    return {
      provider: "gemini",
      url: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
      apiKey: gemini,
      model: "gemini-2.5-flash",
    };
  }

  // If Qwen fast model is explicitly requested on Groq
  if (modelId.includes("qwen") && groq) {
    return {
      provider: "groq",
      url: "https://api.groq.com/openai/v1/chat/completions",
      apiKey: groq,
      model: "qwen/qwen3-32b",
    };
  }

  // Primary: Groq GPT-OSS 120B reasoning model
  if (groq && !modelId.includes("gemini")) {
    return {
      provider: "groq",
      url: "https://api.groq.com/openai/v1/chat/completions",
      apiKey: groq,
      model: "openai/gpt-oss-120b",
    };
  }

  // Fallback: Gemini 2.5 Flash
  if (gemini) {
    return {
      provider: "gemini",
      url: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
      apiKey: gemini,
      model: "gemini-2.5-flash",
    };
  }

  // Fallback to OpenRouter Auto if only BYOK key is supplied
  if (openrouter) {
    return {
      provider: "openrouter",
      url: `${OPENROUTER_API_BASE}/chat/completions`,
      apiKey: openrouter,
      model: "openrouter/auto",
      headers: {
        "Content-Type": "application/json",
        ...buildOpenRouterHeaders(openrouter),
      },
    };
  }

  return null;
}

export function markCloudDown(_reason: string, _ms = 0) {
  // Intentionally disabled: transient provider errors must never globally blackhole fallback providers.
}

export function clearCloudDown() {
  // No-op preserved for backward module compatibility.
}

export function cloudUnavailable() {
  return false;
}

export function isQuotaError(status: number, detail: string) {
  return status === 402 || status === 429 || /credit|quota|subscription|billing|insufficient/i.test(detail);
}

export interface LlmStatusOptions {
  hasByokOpenRouter?: boolean;
  ollamaReachable?: boolean;
  ollamaModel?: string;
  ollamaBaseUrl?: string;
  gatewayKeys?: GatewayKeys;
}

export function llmStatus(input: boolean | LlmStatusOptions = false) {
  const opts: LlmStatusOptions =
    typeof input === "boolean" ? { hasByokOpenRouter: input } : input;
  const gKeys = opts.gatewayKeys;
  const hasByokOpenRouter = Boolean(opts.hasByokOpenRouter || gKeys?.openrouterKey?.trim());
  const openrouter = hasByokOpenRouter || Boolean(key("OPENROUTER_API_KEY"));
  const groq = Boolean(gKeys?.groqKey?.trim() || key("GROQ_API_KEY"));
  const gemini = Boolean(gKeys?.geminiKey?.trim() || key("GEMINI_API_KEY"));
  const openai = Boolean(gKeys?.openaiKey?.trim() || key("OPENAI_API_KEY"));
  const anthropic = Boolean(gKeys?.anthropicKey?.trim() || key("ANTHROPIC_API_KEY"));
  const deepseek = Boolean(gKeys?.deepseekKey?.trim() || key("DEEPSEEK_API_KEY"));
  const xai = Boolean(gKeys?.xaiKey?.trim());
  const mistral = Boolean(gKeys?.mistralKey?.trim() || key("MISTRAL_API_KEY"));
  const together = Boolean(gKeys?.togetherKey?.trim() || key("TOGETHER_API_KEY"));
  const fireworks = Boolean(gKeys?.fireworksKey?.trim() || key("FIREWORKS_API_KEY"));
  const perplexity = Boolean(gKeys?.perplexityKey?.trim() || key("PERPLEXITY_API_KEY"));
  const cohere = Boolean(gKeys?.cohereKey?.trim() || key("COHERE_API_KEY"));
  const custom = Boolean(gKeys?.customBaseUrl?.trim());
  const ollamaReady = Boolean(opts.ollamaReachable && opts.ollamaModel?.trim());
  const route = resolveLlm("groq-gpt-120b", {
    openrouterKey: openrouter ? "configured" : undefined,
  });
  const anyCloudConfigured =
    Boolean(route) ||
    openai ||
    anthropic ||
    deepseek ||
    xai ||
    mistral ||
    together ||
    fireworks ||
    perplexity ||
    cohere ||
    custom;
  const aiReady = anyCloudConfigured || ollamaReady;
  const activeProvider =
    route?.provider ??
    (openai
      ? "openai"
      : anthropic
        ? "anthropic"
        : deepseek
          ? "deepseek"
          : mistral
            ? "mistral"
            : xai
              ? "xai"
              : together
                ? "together"
                : fireworks
                  ? "fireworks"
                  : perplexity
                    ? "perplexity"
                    : cohere
                      ? "cohere"
                      : custom
                        ? "custom"
                        : ollamaReady
                          ? "ollama"
                          : "none");
  const activeModel =
    route?.model ??
    (openai
      ? "gpt-4.1"
      : anthropic
        ? "claude-sonnet-4-20250514"
        : deepseek
          ? "deepseek-chat"
          : ollamaReady
            ? `ollama/${opts.ollamaModel}`
            : null);

  const cloudEntry = (
    id: CloudProviderName,
    label: string,
    configured: boolean,
    noteConfigured: string,
    noteUnconfigured: string,
  ) => ({
    id,
    label,
    configured,
    active: activeProvider === id,
    status: (configured ? "configured" : "not_configured") as ProviderConnectionStatus,
    required: false,
    note: configured ? noteConfigured : noteUnconfigured,
  });

  return {
    ai: aiReady,
    provider: activeProvider,
    model: activeModel,
    cloud: anyCloudConfigured ? "ready" : ollamaReady ? "ollama" : "unconfigured",
    note: anyCloudConfigured
      ? `Model gateway ready via ${activeProvider}.`
      : ollamaReady
        ? `Local Ollama ready (${opts.ollamaModel}).`
        : "No AI provider connected. Connect any cloud provider API key or local Ollama.",
    providers: [
      cloudEntry(
        "openrouter",
        "OpenRouter (300+ Models)",
        openrouter,
        "OpenRouter key active across curated & OpenRouter models.",
        "Enter an OpenRouter key to access 300+ cloud & free models.",
      ),
      cloudEntry("openai", "OpenAI Direct", openai, "OpenAI GPT-4.1 / GPT-4o ready.", "Add your OpenAI API key in Model Providers."),
      cloudEntry("anthropic", "Anthropic Claude Direct", anthropic, "Anthropic Claude Sonnet 4 / Haiku ready.", "Add your Anthropic API key in Model Providers."),
      cloudEntry("gemini", "Google Gemini", gemini, "Gemini 2.5 Flash ready.", "Add your Google AI Studio key in Model Providers."),
      cloudEntry("groq", "Groq (LPU)", groq, "Groq GPT-OSS 120B & Qwen3 32B ready.", "Add your Groq API key in Model Providers."),
      cloudEntry("deepseek", "DeepSeek", deepseek, "DeepSeek V3 / R1 ready.", "Add your DeepSeek API key in Model Providers."),
      cloudEntry("xai", "xAI Grok (BYOK)", xai, "xAI Grok 3 BYOK ready.", "Add your personal xAI BYOK key in Model Providers."),
      cloudEntry("mistral", "Mistral AI", mistral, "Mistral Large & Codestral ready.", "Add your Mistral API key in Model Providers."),
      cloudEntry("together", "Together AI", together, "Llama 3.3 70B Turbo ready.", "Add your Together AI key in Model Providers."),
      cloudEntry("fireworks", "Fireworks AI", fireworks, "Fireworks serverless DeepSeek ready.", "Add your Fireworks API key in Model Providers."),
      cloudEntry("perplexity", "Perplexity Sonar", perplexity, "Sonar Pro live web-grounded search ready.", "Add your Perplexity key in Model Providers."),
      cloudEntry("cohere", "Cohere", cohere, "Command A RAG & tool model ready.", "Add your Cohere key in Model Providers."),
      cloudEntry("custom", "Custom OpenAI-Compatible", custom, `Custom endpoint (${gKeys?.customBaseUrl || "configured"}) ready.`, "Configure any custom OpenAI-compatible base URL."),
      {
        id: "ollama" as const,
        label: "Ollama (Local)",
        configured: Boolean(opts.ollamaModel?.trim()),
        active: activeProvider === "ollama",
        status: (ollamaReady
          ? "connected"
          : opts.ollamaReachable
            ? "configured"
            : opts.ollamaBaseUrl
              ? "unavailable"
              : "not_configured") as ProviderConnectionStatus,
        required: false,
        note: ollamaReady
          ? `Connected to ${opts.ollamaBaseUrl || "127.0.0.1:11434"} (${opts.ollamaModel}).`
          : opts.ollamaReachable
            ? "Ollama is reachable — pull/select a default model in Models & Ollama."
            : "Local Ollama not detected on 127.0.0.1:11434.",
      },
    ],
  };
}
