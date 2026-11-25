import { env } from "@/lib/env.server";
import { buildOpenRouterHeaders } from "@/modules/model-gateway/openrouter.server";
import { OPENROUTER_API_BASE, type RoutingMode } from "@/modules/model-gateway/types";

export type LlmProviderName = "openrouter" | "groq" | "gemini";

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
      model: "gemini-3.5-flash",
    };
  }

  // If Qwen fast model is explicitly requested on Groq
  if (modelId.includes("qwen") && groq) {
    return {
      provider: "groq",
      url: "https://api.groq.com/openai/v1/chat/completions",
      apiKey: groq,
      model: "qwen/qwen3.8-27b",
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

  // Fallback: Gemini 3.5 Flash
  if (gemini) {
    return {
      provider: "gemini",
      url: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
      apiKey: gemini,
      model: "gemini-3.5-flash",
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

let cloudDownUntil = 0;
let cloudDownReason = "";

export function markCloudDown(reason: string, ms = 10 * 60 * 1000) {
  cloudDownUntil = Date.now() + ms;
  cloudDownReason = reason.slice(0, 240);
}

export function clearCloudDown() {
  cloudDownUntil = 0;
  cloudDownReason = "";
}

export function cloudUnavailable() {
  return Date.now() < cloudDownUntil;
}

export function isQuotaError(status: number, detail: string) {
  return status === 402 || status === 429 || /credit|quota|subscription|billing|insufficient/i.test(detail);
}

export function llmStatus(hasByokOpenRouter = false) {
  const openrouter = hasByokOpenRouter || Boolean(key("OPENROUTER_API_KEY"));
  const groq = Boolean(key("GROQ_API_KEY"));
  const gemini = Boolean(key("GEMINI_API_KEY"));
  const route = resolveLlm("groq-gpt-120b", {
    openrouterKey: openrouter ? "configured" : undefined,
  });
  const down = cloudUnavailable();
  return {
    ai: Boolean(route),
    provider: down ? "local" : (route?.provider ?? "none"),
    model: down ? "tyc-local" : (route?.model ?? null),
    cloud: route && !down ? "ready" : "local",
    note: down
      ? cloudDownReason
      : route
        ? "Cloud model gateway is ready."
        : "No cloud key configured. Local heuristic core is answering.",
    providers: [
      {
        id: "openrouter" as const,
        label: "OpenRouter (BYOK)",
        configured: openrouter,
        active: route?.provider === "openrouter",
        required: false,
        note: openrouter
          ? "OpenRouter BYOK key active for /api/v1/models & multi-model routing."
          : "Enter your session-only OpenRouter key below to unlock 200+ cloud & free models.",
      },
      {
        id: "groq" as const,
        label: "Groq (LPU)",
        configured: groq,
        active: route?.provider === "groq",
        required: true,
        note: "Active primary LLM (openai/gpt-oss-120b & qwen3.8-27b).",
      },
      {
        id: "gemini" as const,
        label: "Gemini",
        configured: gemini,
        active: route?.provider === "gemini",
        required: false,
        note: "Active fallback LLM (gemini-3.5-flash via Google AI Studio).",
      },
      {
        id: "grok" as const,
        label: "xAI (Grok)",
        configured: false,
        active: false,
        required: false,
        note: "Disabled per project configuration.",
      },
    ],
  };
}
