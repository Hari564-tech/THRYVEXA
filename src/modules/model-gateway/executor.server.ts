import { redactSecrets } from "../security/redact.ts";
import { OllamaProvider } from "./ollama.server.ts";
import { buildOpenRouterHeaders } from "./openrouter.server.ts";
import { DEFAULT_MODEL_CATALOG, estimateCostUsd, selectModelRoute } from "./registry.ts";
import {
  OPENROUTER_API_BASE,
  type ModelDescriptor,
  type ModelProviderId,
  type ModelRequirements,
  type RoutingMode,
} from "./types.ts";

export interface GatewayKeys {
  openrouterKey?: string;
  groqKey?: string;
  geminiKey?: string;
  ollamaBaseUrl?: string;
}

export interface ResolvedProviderEndpoint {
  provider: "openrouter" | "groq" | "gemini";
  url: string;
  apiKey: string;
  model: string;
  headers: Record<string, string>;
  descriptor: ModelDescriptor;
}

export interface GatewayCompletionMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface GatewayCompletionResult {
  ok: boolean;
  text: string;
  reasoning?: string;
  provider: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
  estimatedCostUsd: number;
  attempts: number;
  error?: string;
}

const GROQ_CHAT_URL = "https://api.groq.com/openai/v1/chat/completions";
const GEMINI_CHAT_URL = "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";
const OPENROUTER_CHAT_URL = `${OPENROUTER_API_BASE}/chat/completions`;

export function extractOpenRouterByokKey(request: Request): string | undefined {
  const raw = request.headers.get("x-openrouter-key")?.trim();
  if (!raw || raw.length < 10 || raw.length > 512) return undefined;
  return raw;
}

export function configuredProvidersFromKeys(keys: GatewayKeys): Set<ModelProviderId> {
  const set = new Set<ModelProviderId>(["local"]);
  if (keys.openrouterKey?.trim()) set.add("openrouter");
  if (keys.groqKey?.trim()) set.add("groq");
  if (keys.geminiKey?.trim()) set.add("gemini");
  if (keys.ollamaBaseUrl?.trim()) set.add("ollama");
  return set;
}

function concreteModelSlug(descriptor: ModelDescriptor): string {
  switch (descriptor.id) {
    case "groq-gpt-120b":
      return "openai/gpt-oss-120b";
    case "groq-qwen-27b":
      return "qwen/qwen3.8-27b";
    case "gemini-flash":
      return "gemini-3.5-flash";
    default:
      return descriptor.id;
  }
}

export function resolveEndpointForDescriptor(
  descriptor: ModelDescriptor,
  keys: GatewayKeys,
): ResolvedProviderEndpoint | null {
  if (descriptor.provider === "openrouter" && keys.openrouterKey?.trim()) {
    const apiKey = keys.openrouterKey.trim();
    return {
      provider: "openrouter",
      url: OPENROUTER_CHAT_URL,
      apiKey,
      model: concreteModelSlug(descriptor),
      headers: {
        "Content-Type": "application/json",
        ...buildOpenRouterHeaders(apiKey),
      },
      descriptor,
    };
  }
  if (descriptor.provider === "groq" && keys.groqKey?.trim()) {
    const apiKey = keys.groqKey.trim();
    return {
      provider: "groq",
      url: GROQ_CHAT_URL,
      apiKey,
      model: concreteModelSlug(descriptor),
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      descriptor,
    };
  }
  if (descriptor.provider === "gemini" && keys.geminiKey?.trim()) {
    const apiKey = keys.geminiKey.trim();
    return {
      provider: "gemini",
      url: GEMINI_CHAT_URL,
      apiKey,
      model: concreteModelSlug(descriptor),
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      descriptor,
    };
  }
  return null;
}

export function resolveGatewayChain(options: {
  mode: RoutingMode;
  preferredModelId?: string;
  taskComplexity?: "low" | "medium" | "high";
  requirements?: ModelRequirements;
  catalog?: readonly ModelDescriptor[];
  keys: GatewayKeys;
}): ResolvedProviderEndpoint[] {
  const catalog = options.catalog?.length ? [...options.catalog] : [...DEFAULT_MODEL_CATALOG];
  // Allow arbitrary OpenRouter vendor/model slugs supplied via Expert / custom selection
  if (
    options.preferredModelId?.includes("/") &&
    options.preferredModelId !== "tyc-local" &&
    options.keys.openrouterKey?.trim() &&
    !catalog.some((m) => m.id === options.preferredModelId)
  ) {
    catalog.unshift({
      id: options.preferredModelId,
      provider: "openrouter",
      label: options.preferredModelId,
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
      pricing: { promptPer1MUsd: 1.0, completionPer1MUsd: 3.0, isFreeTier: false },
      available: true,
      source: "openrouter_live",
    });
  }

  const selection = selectModelRoute({
    mode: options.mode,
    preferredModelId: options.preferredModelId,
    taskComplexity: options.taskComplexity ?? "medium",
    configuredProviders: configuredProvidersFromKeys(options.keys),
    requirements: options.requirements,
    catalog,
  });

  const ordered = [
    ...(selection.primary ? [selection.primary] : []),
    ...selection.fallbacks,
  ];
  return ordered
    .map((desc) => resolveEndpointForDescriptor(desc, options.keys))
    .filter((ep): ep is ResolvedProviderEndpoint => Boolean(ep));
}

function isRetryableStatus(status: number) {
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

export async function executeGatewayCompletion(options: {
  messages: GatewayCompletionMessage[];
  mode?: RoutingMode;
  preferredModelId?: string;
  taskComplexity?: "low" | "medium" | "high";
  requirements?: ModelRequirements;
  catalog?: readonly ModelDescriptor[];
  keys: GatewayKeys;
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
  maxRetriesPerEndpoint?: number;
  ollamaOptions?: { num_ctx?: number; num_predict?: number; keep_alive?: string };
  fetchImpl?: typeof fetch;
}): Promise<GatewayCompletionResult> {
  const fetchFn = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 25_000;
  const maxRetries = options.maxRetriesPerEndpoint ?? 1;

  // Route explicit `ollama:<model>` or `ollama/<model>` directly via OllamaProvider
  if (
    options.preferredModelId &&
    (options.preferredModelId.startsWith("ollama:") || options.preferredModelId.startsWith("ollama/"))
  ) {
    const modelTag = options.preferredModelId.replace(/^ollama[:/]/, "").trim();
    const ollama = new OllamaProvider({
      baseUrl: options.keys.ollamaBaseUrl,
      fetchImpl: fetchFn,
      timeoutMs,
    });
    const res = await ollama.chat(options.messages, {
      model: modelTag,
      stream: true,
      options: {
        num_ctx: options.ollamaOptions?.num_ctx,
        num_predict: options.ollamaOptions?.num_predict ?? options.maxTokens,
        temperature: options.temperature,
        keep_alive: options.ollamaOptions?.keep_alive,
        timeoutMs,
      },
    });
    if (res.ok) {
      return {
        ok: true,
        text: res.text,
        reasoning: res.thinking,
        provider: "ollama",
        model: modelTag,
        promptTokens: res.promptTokens,
        completionTokens: res.completionTokens,
        estimatedCostUsd: 0,
        attempts: 1,
      };
    }
    // If Ollama call failed and cloud fallback keys are unavailable, return clean Ollama error
    if (!options.keys.groqKey?.trim() && !options.keys.geminiKey?.trim() && !options.keys.openrouterKey?.trim()) {
      return {
        ok: false,
        text: "",
        provider: "ollama",
        model: modelTag,
        promptTokens: 0,
        completionTokens: 0,
        estimatedCostUsd: 0,
        attempts: 1,
        error: res.error,
      };
    }
  }

  const chain = resolveGatewayChain({
    mode: options.mode ?? "smart",
    preferredModelId: options.preferredModelId,
    taskComplexity: options.taskComplexity,
    requirements: options.requirements,
    catalog: options.catalog,
    keys: options.keys,
  });

  if (chain.length === 0) {
    return {
      ok: false,
      text: "",
      provider: "none",
      model: options.preferredModelId ?? "none",
      promptTokens: 0,
      completionTokens: 0,
      estimatedCostUsd: 0,
      attempts: 0,
      error: "No configured model provider endpoint matches the active routing request.",
    };
  }

  let attempts = 0;
  let lastError = "Model execution failed.";

  for (const endpoint of chain) {
    for (let retry = 0; retry <= maxRetries; retry++) {
      attempts += 1;
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), timeoutMs);
      try {
        const res = await fetchFn(endpoint.url, {
          method: "POST",
          headers: endpoint.headers,
          signal: ac.signal,
          body: JSON.stringify({
            model: endpoint.model,
            stream: false,
            max_tokens: options.maxTokens ?? 2000,
            temperature: options.temperature ?? 0.35,
            messages: options.messages,
          }),
        });

        if (!res.ok) {
          const detail = redactSecrets(await res.text().catch(() => "")).slice(0, 180);
          lastError = `${endpoint.provider}:${endpoint.model} HTTP ${res.status}${detail ? ` (${detail})` : ""}`;
          if (isRetryableStatus(res.status) && retry < maxRetries) {
            await new Promise((r) => setTimeout(r, 150 * (retry + 1)));
            continue;
          }
          break;
        }

        const payload = (await res.json()) as {
          choices?: {
            message?: { content?: string; reasoning?: string; reasoning_content?: string };
          }[];
          usage?: { prompt_tokens?: number; completion_tokens?: number };
        };

        const msg = payload?.choices?.[0]?.message;
        const text = typeof msg?.content === "string" ? msg.content : "";
        const reasoning =
          typeof msg?.reasoning === "string"
            ? msg.reasoning
            : typeof msg?.reasoning_content === "string"
              ? msg.reasoning_content
              : undefined;

        const promptTokens =
          typeof payload?.usage?.prompt_tokens === "number"
            ? payload.usage.prompt_tokens
            : Math.ceil(options.messages.map((m) => m.content.length).reduce((a, b) => a + b, 0) / 4);
        const completionTokens =
          typeof payload?.usage?.completion_tokens === "number"
            ? payload.usage.completion_tokens
            : Math.ceil(text.length / 4);

        return {
          ok: true,
          text,
          reasoning,
          provider: endpoint.provider,
          model: endpoint.descriptor.id,
          promptTokens,
          completionTokens,
          estimatedCostUsd: estimateCostUsd(endpoint.descriptor.pricing, promptTokens, completionTokens),
          attempts,
        };
      } catch (err) {
        lastError = redactSecrets(err instanceof Error ? err.message : "Network error");
        if (retry < maxRetries) {
          await new Promise((r) => setTimeout(r, 120 * (retry + 1)));
          continue;
        }
      } finally {
        clearTimeout(timer);
      }
    }
  }

  return {
    ok: false,
    text: "",
    provider: chain[0].provider,
    model: chain[0].descriptor.id,
    promptTokens: 0,
    completionTokens: 0,
    estimatedCostUsd: 0,
    attempts,
    error: redactSecrets(lastError),
  };
}
