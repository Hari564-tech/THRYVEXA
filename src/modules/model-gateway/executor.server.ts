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
  openaiKey?: string;
  anthropicKey?: string;
  deepseekKey?: string;
  xaiKey?: string;
  mistralKey?: string;
  togetherKey?: string;
  fireworksKey?: string;
  perplexityKey?: string;
  cohereKey?: string;
  customApiKey?: string;
  customBaseUrl?: string;
  customModel?: string;
  ollamaBaseUrl?: string;
}

export type CloudProviderName =
  | "openrouter"
  | "groq"
  | "gemini"
  | "openai"
  | "anthropic"
  | "deepseek"
  | "xai"
  | "mistral"
  | "together"
  | "fireworks"
  | "perplexity"
  | "cohere"
  | "custom";

export interface ResolvedProviderEndpoint {
  provider: CloudProviderName;
  protocol?: "openai" | "anthropic";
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
  usageSource?: "provider" | "estimated";
  estimatedCostUsd: number;
  attempts: number;
  error?: string;
}

const GROQ_CHAT_URL = "https://api.groq.com/openai/v1/chat/completions";
const GEMINI_CHAT_URL = "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";
const OPENAI_CHAT_URL = "https://api.openai.com/v1/chat/completions";
const ANTHROPIC_CHAT_URL = "https://api.anthropic.com/v1/messages";
const DEEPSEEK_CHAT_URL = "https://api.deepseek.com/v1/chat/completions";
const XAI_CHAT_URL = "https://api.x.ai/v1/chat/completions";
const MISTRAL_CHAT_URL = "https://api.mistral.ai/v1/chat/completions";
const TOGETHER_CHAT_URL = "https://api.together.xyz/v1/chat/completions";
const FIREWORKS_CHAT_URL = "https://api.fireworks.ai/inference/v1/chat/completions";
const PERPLEXITY_CHAT_URL = "https://api.perplexity.ai/chat/completions";
const COHERE_CHAT_URL = "https://api.cohere.com/compatibility/v1/chat/completions";
const OPENROUTER_CHAT_URL = `${OPENROUTER_API_BASE}/chat/completions`;

export function extractOpenRouterByokKey(request: Request): string | undefined {
  const raw = request.headers.get("x-openrouter-key")?.trim();
  if (!raw || raw.length < 10 || raw.length > 512) return undefined;
  return raw;
}

export function configuredProvidersFromKeys(keys: GatewayKeys): Set<ModelProviderId> {
  const set = new Set<ModelProviderId>();
  if (keys.openrouterKey?.trim()) set.add("openrouter");
  if (keys.groqKey?.trim()) set.add("groq");
  if (keys.geminiKey?.trim()) set.add("gemini");
  if (keys.openaiKey?.trim()) set.add("openai");
  if (keys.anthropicKey?.trim()) set.add("anthropic");
  if (keys.deepseekKey?.trim()) set.add("deepseek");
  if (keys.xaiKey?.trim()) set.add("xai");
  if (keys.mistralKey?.trim()) set.add("mistral");
  if (keys.togetherKey?.trim()) set.add("together");
  if (keys.fireworksKey?.trim()) set.add("fireworks");
  if (keys.perplexityKey?.trim()) set.add("perplexity");
  if (keys.cohereKey?.trim()) set.add("cohere");
  if (keys.customBaseUrl?.trim() && (keys.customApiKey?.trim() || keys.customModel?.trim())) {
    set.add("custom");
  }
  if (keys.ollamaBaseUrl?.trim()) set.add("ollama");
  return set;
}

function concreteModelSlug(descriptor: ModelDescriptor, keys?: GatewayKeys): string {
  switch (descriptor.id) {
    case "groq-gpt-120b":
      return "openai/gpt-oss-120b";
    case "groq-qwen-27b":
      return "qwen/qwen3-32b";
    case "gemini-flash":
      return "gemini-2.5-flash";
    case "custom-model":
      return keys?.customModel?.trim() || "gpt-4o-mini";
    default:
      if (descriptor.id.startsWith("custom:")) {
        return descriptor.id.slice("custom:".length) || keys?.customModel?.trim() || "gpt-4o-mini";
      }
      return descriptor.id;
  }
}

export function resolveEndpointForDescriptor(
  descriptor: ModelDescriptor,
  keys: GatewayKeys,
): ResolvedProviderEndpoint | null {
  const bearer = (
    provider: CloudProviderName,
    url: string,
    apiKey: string | undefined,
  ): ResolvedProviderEndpoint | null => {
    const clean = apiKey?.trim();
    if (!clean) return null;
    return {
      provider,
      protocol: "openai",
      url,
      apiKey: clean,
      model: concreteModelSlug(descriptor, keys),
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${clean}`,
      },
      descriptor,
    };
  };

  if (descriptor.provider === "openrouter" && keys.openrouterKey?.trim()) {
    const apiKey = keys.openrouterKey.trim();
    return {
      provider: "openrouter",
      protocol: "openai",
      url: OPENROUTER_CHAT_URL,
      apiKey,
      model: concreteModelSlug(descriptor, keys),
      headers: {
        "Content-Type": "application/json",
        ...buildOpenRouterHeaders(apiKey),
      },
      descriptor,
    };
  }
  if (descriptor.provider === "anthropic" && keys.anthropicKey?.trim()) {
    const apiKey = keys.anthropicKey.trim();
    return {
      provider: "anthropic",
      protocol: "anthropic",
      url: ANTHROPIC_CHAT_URL,
      apiKey,
      model: concreteModelSlug(descriptor, keys),
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      descriptor,
    };
  }
  if (descriptor.provider === "groq") return bearer("groq", GROQ_CHAT_URL, keys.groqKey);
  if (descriptor.provider === "gemini") return bearer("gemini", GEMINI_CHAT_URL, keys.geminiKey);
  if (descriptor.provider === "openai") return bearer("openai", OPENAI_CHAT_URL, keys.openaiKey);
  if (descriptor.provider === "deepseek") return bearer("deepseek", DEEPSEEK_CHAT_URL, keys.deepseekKey);
  if (descriptor.provider === "xai") return bearer("xai", XAI_CHAT_URL, keys.xaiKey);
  if (descriptor.provider === "mistral") return bearer("mistral", MISTRAL_CHAT_URL, keys.mistralKey);
  if (descriptor.provider === "together") return bearer("together", TOGETHER_CHAT_URL, keys.togetherKey);
  if (descriptor.provider === "fireworks") return bearer("fireworks", FIREWORKS_CHAT_URL, keys.fireworksKey);
  if (descriptor.provider === "perplexity") return bearer("perplexity", PERPLEXITY_CHAT_URL, keys.perplexityKey);
  if (descriptor.provider === "cohere") return bearer("cohere", COHERE_CHAT_URL, keys.cohereKey);

  if (descriptor.provider === "custom" && keys.customBaseUrl?.trim()) {
    const base = keys.customBaseUrl.trim().replace(/\/+$/, "");
    const chatUrl = base.endsWith("/chat/completions") ? base : `${base}/chat/completions`;
    const apiKey = keys.customApiKey?.trim() || "local-none";
    return {
      provider: "custom",
      protocol: "openai",
      url: chatUrl,
      apiKey,
      model: concreteModelSlug(descriptor, keys),
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      descriptor,
    };
  }
  return null;
}

export function buildProviderRequestPayload(
  endpoint: ResolvedProviderEndpoint,
  options: {
    messages: GatewayCompletionMessage[];
    stream: boolean;
    maxTokens: number;
    temperature: number;
  },
): Record<string, unknown> {
  if (endpoint.protocol === "anthropic") {
    const systemText = options.messages
      .filter((m) => m.role === "system")
      .map((m) => m.content)
      .join("\n\n")
      .trim();
    const nonSystem = options.messages
      .filter((m) => m.role !== "system")
      .map((m) => ({ role: m.role, content: m.content }));
    return {
      model: endpoint.model,
      max_tokens: options.maxTokens,
      temperature: options.temperature,
      stream: options.stream,
      ...(systemText ? { system: systemText } : {}),
      messages: nonSystem.length > 0 ? nonSystem : [{ role: "user", content: "Hello" }],
    };
  }

  return {
    model: endpoint.model,
    stream: options.stream,
    max_tokens: options.maxTokens,
    temperature: options.temperature,
    messages: options.messages,
  };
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
    options.preferredModelId?.startsWith("custom:") &&
    options.keys.customBaseUrl?.trim() &&
    !catalog.some((m) => m.id === options.preferredModelId)
  ) {
    catalog.unshift({
      id: options.preferredModelId,
      provider: "custom",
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
      pricing: { promptPer1MUsd: 0, completionPer1MUsd: 0, isFreeTier: true },
      available: true,
      source: "curated_default",
    });
  } else if (
    options.preferredModelId?.includes("/") &&
    options.preferredModelId !== "tyc-local" &&
    !options.preferredModelId.startsWith("ollama/") &&
    !options.preferredModelId.startsWith("ollama:") &&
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
    // If Ollama call failed and no cloud fallback keys are configured, return clean Ollama error
    const fallbackConfigured = configuredProvidersFromKeys({ ...options.keys, ollamaBaseUrl: undefined });
    if (fallbackConfigured.size === 0) {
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
  let lastEndpoint = chain[0];

  for (const endpoint of chain) {
    lastEndpoint = endpoint;
    for (let retry = 0; retry <= maxRetries; retry++) {
      attempts += 1;
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), timeoutMs);
      try {
        const res = await fetchFn(endpoint.url, {
          method: "POST",
          headers: endpoint.headers,
          signal: ac.signal,
          body: JSON.stringify(
            buildProviderRequestPayload(endpoint, {
              messages: options.messages,
              stream: false,
              maxTokens: options.maxTokens ?? 2000,
              temperature: options.temperature ?? 0.35,
            }),
          ),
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

        if (endpoint.protocol === "anthropic") {
          const payload = (await res.json()) as {
            content?: { type?: string; text?: string; thinking?: string }[];
            usage?: { input_tokens?: number; output_tokens?: number };
          };
          const blocks = payload?.content ?? [];
          const text = blocks
            .filter((b) => b.type === "text" && typeof b.text === "string")
            .map((b) => b.text)
            .join("");
          const reasoning = blocks
            .filter((b) => b.type === "thinking" && typeof b.thinking === "string")
            .map((b) => b.thinking)
            .join("") || undefined;
          const hasProviderUsage =
            typeof payload?.usage?.input_tokens === "number" &&
            typeof payload?.usage?.output_tokens === "number";
          const promptTokens =
            typeof payload?.usage?.input_tokens === "number"
              ? payload.usage.input_tokens
              : Math.ceil(options.messages.map((m) => m.content.length).reduce((a, b) => a + b, 0) / 4);
          const completionTokens =
            typeof payload?.usage?.output_tokens === "number"
              ? payload.usage.output_tokens
              : Math.ceil(text.length / 4);
          return {
            ok: true,
            text,
            reasoning,
            provider: endpoint.provider,
            model: endpoint.descriptor.id,
            promptTokens,
            completionTokens,
            usageSource: hasProviderUsage ? "provider" : "estimated",
            estimatedCostUsd: estimateCostUsd(endpoint.descriptor.pricing, promptTokens, completionTokens),
            attempts,
          };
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

        const hasProviderUsage =
          typeof payload?.usage?.prompt_tokens === "number" &&
          typeof payload?.usage?.completion_tokens === "number";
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
          usageSource: hasProviderUsage ? "provider" : "estimated",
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
    provider: lastEndpoint.provider,
    model: lastEndpoint.descriptor.id,
    promptTokens: 0,
    completionTokens: 0,
    usageSource: "estimated",
    estimatedCostUsd: 0,
    attempts,
    error: redactSecrets(lastError),
  };
}
