export type ModelOption = {
  id: string;
  name: string;
  vendor: string;
  blurb: string;
  thinking: boolean;
  requiresByok?: boolean;
};

export const DEFAULT_MODEL = "groq-gpt-120b";

export const MODELS: ModelOption[] = [
  {
    id: "groq-gpt-120b",
    name: "TYC Core",
    vendor: "Groq · GPT-OSS 120B",
    blurb: "High-reasoning deep cloud model with reasoning trace",
    thinking: true,
  },
  {
    id: "groq-qwen-27b",
    name: "TYC Fast",
    vendor: "Groq · Qwen 27B",
    blurb: "Ultra-fast response model on Groq LPU",
    thinking: false,
  },
  {
    id: "gemini-flash",
    name: "TYC Gemini",
    vendor: "Google · Gemini 3.5 Flash",
    blurb: "High-speed intelligence via Google AI Studio",
    thinking: true,
  },
  {
    id: "openrouter/auto",
    name: "OpenRouter Auto",
    vendor: "OpenRouter BYOK",
    blurb: "Intelligent multi-provider router via OpenRouter API",
    thinking: true,
    requiresByok: true,
  },
  {
    id: "anthropic/claude-sonnet-4",
    name: "Claude Sonnet 4",
    vendor: "OpenRouter BYOK",
    blurb: "Flagship coding & architecture model via OpenRouter",
    thinking: true,
    requiresByok: true,
  },
  {
    id: "deepseek/deepseek-chat",
    name: "DeepSeek V3",
    vendor: "OpenRouter BYOK",
    blurb: "Cost-efficient reasoning & code generation via OpenRouter",
    thinking: false,
    requiresByok: true,
  },
  {
    id: "qwen/qwen-2.5-coder-32b-instruct:free",
    name: "Qwen Coder Free",
    vendor: "OpenRouter BYOK",
    blurb: "Zero-cost coding model via OpenRouter free tier",
    thinking: false,
    requiresByok: true,
  },
  {
    id: "tyc-local",
    name: "TYC Local",
    vendor: "On-box",
    blurb: "Answers immediately. No cloud round trip.",
    thinking: false,
  },
];

export function findModel(id: string): ModelOption {
  const clean = (id || "").trim();
  if (clean === "grok-4.5") return MODELS[0];
  const exact = MODELS.find((m) => m.id === clean);
  if (exact) return exact;
  if (clean.includes("/")) {
    return {
      id: clean,
      name: clean.split("/").pop() ?? clean,
      vendor: "OpenRouter BYOK",
      blurb: "Custom OpenRouter model",
      thinking: false,
      requiresByok: true,
    };
  }
  return MODELS[0];
}

export const ALLOWED_MODEL_IDS = new Set(MODELS.map((m) => m.id));
