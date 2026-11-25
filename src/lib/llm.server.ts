import { env } from "@/lib/env.server";

export type LlmProviderName = "groq" | "gemini";

export type LlmRoute = {
  provider: LlmProviderName;
  url: string;
  apiKey: string;
  model: string;
};

function key(name: string) {
  return env(name) ?? "";
}

/**
 * Cloud LLM Routing: Groq (Primary) & Gemini (Secondary/Multimodal).
 * XAI is completely disabled per project configuration ("DONT USE XAI").
 * Keys stay on the server. Never return them to the client.
 */
export function resolveLlm(requestedModel: string): LlmRoute | null {
  const modelId = (requestedModel || "").trim().toLowerCase();

  const groq = key("GROQ_API_KEY");
  const gemini = key("GEMINI_API_KEY");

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

export function llmStatus() {
  const groq = Boolean(key("GROQ_API_KEY"));
  const gemini = Boolean(key("GEMINI_API_KEY"));
  const route = resolveLlm("groq-gpt-120b");
  const down = cloudUnavailable();
  return {
    ai: Boolean(route),
    provider: down ? "local" : (route?.provider ?? "none"),
    model: down ? "tyc-local" : (route?.model ?? null),
    cloud: route && !down ? "ready" : "local",
    note: down ? cloudDownReason : route ? "Cloud model is available." : "Cloud model is not configured. Local core is answering.",
    providers: [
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
