export type ModelOption = {
  id: string;
  name: string;
  vendor: string;
  providerId?: string;
  blurb: string;
  thinking: boolean;
  requiresByok?: boolean;
};

export const DEFAULT_MODEL = "groq-gpt-120b";

export const MODELS: ModelOption[] = [
  {
    id: "openrouter/auto",
    name: "OpenRouter Auto",
    vendor: "OpenRouter",
    providerId: "openrouter",
    blurb: "Intelligent multi-provider router across 300+ models via OpenRouter",
    thinking: true,
    requiresByok: true,
  },
  {
    id: "gpt-4.1",
    name: "GPT-4.1",
    vendor: "OpenAI",
    providerId: "openai",
    blurb: "Flagship OpenAI coding & instruction-following model",
    thinking: true,
    requiresByok: true,
  },
  {
    id: "gpt-4o-mini",
    name: "GPT-4o Mini",
    vendor: "OpenAI",
    providerId: "openai",
    blurb: "Fast, low-cost OpenAI model for everyday code & chat",
    thinking: false,
    requiresByok: true,
  },
  {
    id: "claude-sonnet-4-20250514",
    name: "Claude Sonnet 4",
    vendor: "Anthropic Direct",
    providerId: "anthropic",
    blurb: "Direct Anthropic Messages API flagship architecture & coding model",
    thinking: true,
    requiresByok: true,
  },
  {
    id: "claude-3-5-haiku-20241022",
    name: "Claude 3.5 Haiku",
    vendor: "Anthropic Direct",
    providerId: "anthropic",
    blurb: "Low-latency direct Anthropic assistant",
    thinking: false,
    requiresByok: true,
  },
  {
    id: "gemini-flash",
    name: "Gemini 2.5 Flash",
    vendor: "Google Gemini",
    providerId: "gemini",
    blurb: "1M-context multimodal intelligence via Google AI Studio",
    thinking: true,
    requiresByok: true,
  },
  {
    id: "groq-gpt-120b",
    name: "GPT-OSS 120B",
    vendor: "Groq LPU",
    providerId: "groq",
    blurb: "High-reasoning deep cloud model with reasoning trace on Groq",
    thinking: true,
  },
  {
    id: "groq-qwen-27b",
    name: "Qwen3 32B",
    vendor: "Groq LPU",
    providerId: "groq",
    blurb: "Ultra-fast response model on Groq LPU",
    thinking: true,
  },
  {
    id: "deepseek-chat",
    name: "DeepSeek V3",
    vendor: "DeepSeek",
    providerId: "deepseek",
    blurb: "Cost-efficient coding & general intelligence via DeepSeek API",
    thinking: false,
    requiresByok: true,
  },
  {
    id: "deepseek-reasoner",
    name: "DeepSeek R1",
    vendor: "DeepSeek",
    providerId: "deepseek",
    blurb: "Deep chain-of-thought reasoning via DeepSeek API",
    thinking: true,
    requiresByok: true,
  },
  {
    id: "grok-3",
    name: "Grok 3",
    vendor: "xAI (BYOK)",
    providerId: "xai",
    blurb: "Flagship xAI reasoning model using your own xAI API key",
    thinking: true,
    requiresByok: true,
  },
  {
    id: "mistral-large-latest",
    name: "Mistral Large",
    vendor: "Mistral AI",
    providerId: "mistral",
    blurb: "Flagship European multilingual & tool-use model",
    thinking: false,
    requiresByok: true,
  },
  {
    id: "codestral-latest",
    name: "Codestral",
    vendor: "Mistral AI",
    providerId: "mistral",
    blurb: "256K-context specialized code generation model from Mistral",
    thinking: false,
    requiresByok: true,
  },
  {
    id: "meta-llama/Llama-3.3-70B-Instruct-Turbo",
    name: "Llama 3.3 70B Turbo",
    vendor: "Together AI",
    providerId: "together",
    blurb: "Open-weights 70B inference hosted on Together AI",
    thinking: false,
    requiresByok: true,
  },
  {
    id: "accounts/fireworks/models/deepseek-v3p1",
    name: "DeepSeek V3 (Fireworks)",
    vendor: "Fireworks AI",
    providerId: "fireworks",
    blurb: "High-throughput serverless inference via Fireworks AI",
    thinking: true,
    requiresByok: true,
  },
  {
    id: "sonar-pro",
    name: "Sonar Pro",
    vendor: "Perplexity",
    providerId: "perplexity",
    blurb: "Web-grounded search & citation intelligence via Perplexity API",
    thinking: true,
    requiresByok: true,
  },
  {
    id: "command-a-03-2025",
    name: "Command A",
    vendor: "Cohere",
    providerId: "cohere",
    blurb: "Enterprise tool-use and RAG powerhouse from Cohere",
    thinking: true,
    requiresByok: true,
  },
  {
    id: "anthropic/claude-sonnet-4",
    name: "Claude Sonnet 4 (OpenRouter)",
    vendor: "OpenRouter",
    providerId: "openrouter",
    blurb: "Claude Sonnet 4 routed through OpenRouter BYOK",
    thinking: true,
    requiresByok: true,
  },
  {
    id: "qwen/qwen-2.5-coder-32b-instruct:free",
    name: "Qwen 2.5 Coder Free",
    vendor: "OpenRouter Free",
    providerId: "openrouter",
    blurb: "Zero-cost coding model via OpenRouter free tier",
    thinking: false,
    requiresByok: true,
  },
  {
    id: "custom-model",
    name: "Custom Provider Model",
    vendor: "Custom OpenAI-Compatible",
    providerId: "custom",
    blurb: "User-configured LM Studio, vLLM, Azure, or custom OpenAI-compatible server",
    thinking: false,
    requiresByok: true,
  },
];

export function findModel(id: string): ModelOption {
  const clean = (id || "").trim();
  const exact = MODELS.find((m) => m.id === clean);
  if (exact) return exact;
  if (clean.startsWith("ollama/") || clean.startsWith("ollama:")) {
    const tag = clean.replace(/^ollama[:/]/, "");
    return {
      id: clean,
      name: tag || "Ollama Model",
      vendor: "Local Ollama",
      providerId: "ollama",
      blurb: "Local offline model served via Ollama",
      thinking: false,
      requiresByok: false,
    };
  }
  if (clean.startsWith("custom:")) {
    const rest = clean.slice("custom:".length);
    const colonIdx = rest.indexOf(":");
    const slug = colonIdx > 0 ? rest.slice(colonIdx + 1) : rest;
    return {
      id: clean,
      name: slug || "Custom Model",
      vendor: "Custom OpenAI-Compatible",
      providerId: "custom",
      blurb: "Custom OpenAI-compatible model endpoint",
      thinking: false,
      requiresByok: true,
    };
  }
  if (clean.includes("/")) {
    return {
      id: clean,
      name: clean.split("/").pop() ?? clean,
      vendor: "OpenRouter BYOK",
      providerId: "openrouter",
      blurb: "Custom OpenRouter model",
      thinking: false,
      requiresByok: true,
    };
  }
  return MODELS[0];
}

export const ALLOWED_MODEL_IDS = new Set(MODELS.map((m) => m.id));
