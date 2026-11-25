export type ModelOption = {
  id: string;
  name: string;
  vendor: string;
  blurb: string;
  thinking: boolean;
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
    id: "tyc-local",
    name: "TYC Local",
    vendor: "On-box",
    blurb: "Answers immediately. No cloud round trip.",
    thinking: false,
  },
];

export function findModel(id: string): ModelOption {
  if (id === "grok-4.5") return MODELS[0];
  return MODELS.find((m) => m.id === id) ?? MODELS[0];
}

export const ALLOWED_MODEL_IDS = new Set(MODELS.map((m) => m.id));
