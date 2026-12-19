import type { SqlClient } from "../projects/projects.server.ts";
import { redactSecrets } from "../security/redact.ts";
import {
  DEFAULT_OLLAMA_BASE_URL,
  OllamaProvider,
  detectOllamaStatus,
  formatOllamaError,
  normalizeOllamaBaseUrl,
} from "./ollama.server.ts";
import { buildOpenRouterHeaders } from "./openrouter.server.ts";
import { DEFAULT_MODEL_CATALOG, selectModelRoute } from "./registry.ts";
import {
  FallbackPolicySchema,
  OPENROUTER_API_BASE,
  type CustomProviderEndpointConfig,
  type FallbackPolicy,
  type GatewayStreamChunk,
  type ModelDescriptor,
  type ModelProviderId,
  type ModelRequirements,
  type RoutingMode,
} from "./types.ts";

export type { GatewayStreamChunk };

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
  customEndpoints?: CustomProviderEndpointConfig[];
  ollamaBaseUrl?: string;
  ollamaDefaultModel?: string;
  ollamaFallbackModel?: string;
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
  protocol?: "openai" | "anthropic" | "gemini";
  url: string;
  nonStreamingUrl?: string;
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
  fallbackFrom?: string;
  promptTokens: number;
  completionTokens: number;
  usageSource?: "provider" | "estimated";
  estimatedCostUsd: number;
  attempts: number;
  error?: string;
}

export interface GatewayUserSettingsLike {
  defaultModelId?: string | null;
  defaultRoutingMode?: RoutingMode;
  fallbackPolicy?: FallbackPolicy;
  preferences?: {
    fallbackPolicy?: FallbackPolicy;
    roleModels?: Partial<Record<string, string>>;
    ollamaBaseUrl?: string;
    ollamaDefaultModel?: string;
    ollamaFallbackModel?: string;
    ollamaNumCtx?: number;
    ollamaTemperature?: number;
    ollamaNumPredict?: number;
    ollamaKeepAlive?: string;
    ollamaTimeoutMs?: number;
  };
}

export interface GatewayExecuteInput {
  messages: GatewayCompletionMessage[];
  mode?: RoutingMode;
  preferredModelId?: string;
  taskModelId?: string | null;
  customAgentModelId?: string | null;
  roleId?: string | null;
  userSettings?: GatewayUserSettingsLike | null;
  userId?: string | null;
  fallbackPolicy?: FallbackPolicy;
  taskComplexity?: "low" | "medium" | "high";
  requirements?: ModelRequirements;
  catalog?: readonly ModelDescriptor[];
  keys?: GatewayKeys;
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
  maxRetriesPerEndpoint?: number;
  retryBaseDelayMs?: number;
  ollamaOptions?: { num_ctx?: number; num_predict?: number; keep_alive?: string };
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  onAttempt?: () => void;
}

export interface ResolvedExecutionModel {
  modelId: string | undefined;
  source: "task" | "custom_agent" | "role" | "user_default" | "preferred" | "router";
  routingMode: RoutingMode;
  fallbackPolicy: FallbackPolicy;
  allowCloud: boolean;
  allowOllama: boolean;
}

const GROQ_CHAT_URL = "https://api.groq.com/openai/v1/chat/completions";
const GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta/models";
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

const STREAM_USAGE_CAPABLE_PROVIDERS = new Set<CloudProviderName>([
  "openrouter",
  "openai",
  "groq",
  "deepseek",
  "xai",
  "together",
  "fireworks",
]);

function cleanModelRef(raw: string | null | undefined): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed || trimmed === "tyc-local") return "";
  return trimmed;
}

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
  const hasPrimaryCustom = Boolean(
    keys.customBaseUrl?.trim() && (keys.customApiKey?.trim() || keys.customModel?.trim()),
  );
  const hasNamedCustom = Boolean(keys.customEndpoints?.some((ep) => ep.baseUrl?.trim()));
  if (hasPrimaryCustom || hasNamedCustom) {
    set.add("custom");
  }
  if (keys.ollamaBaseUrl?.trim()) set.add("ollama");
  return set;
}

function findMatchingCustomEndpoint(
  descriptorId: string,
  keys?: GatewayKeys,
): CustomProviderEndpointConfig | null {
  const list = keys?.customEndpoints ?? [];
  if (descriptorId.startsWith("custom:")) {
    const rest = descriptorId.slice("custom:".length);
    const sep = rest.indexOf(":");
    if (sep > 0) {
      const epId = rest.slice(0, sep);
      const byId = list.find((ep) => ep.id === epId);
      if (byId) return byId;
    }
    const byIdOrModel = list.find((ep) => ep.id === rest || ep.defaultModel === rest);
    if (byIdOrModel) return byIdOrModel;
  }
  if (list.length > 0) return list[0];
  if (keys?.customBaseUrl?.trim()) {
    return {
      id: "custom",
      label: "Custom OpenAI-Compatible",
      baseUrl: keys.customBaseUrl.trim(),
      defaultModel: keys.customModel?.trim() || "gpt-4o-mini",
      apiKey: keys.customApiKey?.trim(),
    };
  }
  return null;
}

function concreteModelSlug(
  descriptor: ModelDescriptor,
  keys?: GatewayKeys,
  matchedCustom?: CustomProviderEndpointConfig | null,
): string {
  switch (descriptor.id) {
    case "groq-gpt-120b":
      return "openai/gpt-oss-120b";
    case "groq-qwen-27b":
      return "qwen/qwen3-32b";
    case "gemini-flash":
      return "gemini-2.5-flash";
    case "custom-model":
      return matchedCustom?.defaultModel?.trim() || keys?.customModel?.trim() || "gpt-4o-mini";
    default:
      if (descriptor.id.startsWith("custom:")) {
        const rest = descriptor.id.slice("custom:".length);
        const sep = rest.indexOf(":");
        if (sep > 0 && matchedCustom && rest.slice(0, sep) === matchedCustom.id) {
          return rest.slice(sep + 1) || matchedCustom.defaultModel?.trim() || "gpt-4o-mini";
        }
        return rest || matchedCustom?.defaultModel?.trim() || keys?.customModel?.trim() || "gpt-4o-mini";
      }
      if (descriptor.provider === "gemini" && descriptor.id.startsWith("models/")) {
        return descriptor.id.slice("models/".length);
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
  if (descriptor.provider === "gemini" && keys.geminiKey?.trim()) {
    const apiKey = keys.geminiKey.trim();
    const model = concreteModelSlug(descriptor, keys);
    return {
      provider: "gemini",
      protocol: "gemini",
      url: `${GEMINI_API_BASE}/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`,
      nonStreamingUrl: `${GEMINI_API_BASE}/${encodeURIComponent(model)}:generateContent`,
      apiKey,
      model,
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      descriptor,
    };
  }
  if (descriptor.provider === "groq") return bearer("groq", GROQ_CHAT_URL, keys.groqKey);
  if (descriptor.provider === "openai") return bearer("openai", OPENAI_CHAT_URL, keys.openaiKey);
  if (descriptor.provider === "deepseek") return bearer("deepseek", DEEPSEEK_CHAT_URL, keys.deepseekKey);
  if (descriptor.provider === "xai") return bearer("xai", XAI_CHAT_URL, keys.xaiKey);
  if (descriptor.provider === "mistral") return bearer("mistral", MISTRAL_CHAT_URL, keys.mistralKey);
  if (descriptor.provider === "together") return bearer("together", TOGETHER_CHAT_URL, keys.togetherKey);
  if (descriptor.provider === "fireworks") return bearer("fireworks", FIREWORKS_CHAT_URL, keys.fireworksKey);
  if (descriptor.provider === "perplexity") return bearer("perplexity", PERPLEXITY_CHAT_URL, keys.perplexityKey);
  if (descriptor.provider === "cohere") return bearer("cohere", COHERE_CHAT_URL, keys.cohereKey);

  if (descriptor.provider === "custom") {
    const matched = findMatchingCustomEndpoint(descriptor.id, keys);
    if (!matched?.baseUrl?.trim()) return null;
    const base = matched.baseUrl.trim().replace(/\/+$/, "");
    const chatUrl = base.endsWith("/chat/completions") ? base : `${base}/chat/completions`;
    const apiKey = matched.apiKey?.trim() || keys.customApiKey?.trim() || "local-none";
    return {
      provider: "custom",
      protocol: "openai",
      url: chatUrl,
      apiKey,
      model: concreteModelSlug(descriptor, keys, matched),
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

  if (endpoint.protocol === "gemini") {
    const systemText = options.messages
      .filter((m) => m.role === "system")
      .map((m) => m.content)
      .join("\n\n")
      .trim();
    const contents = options.messages
      .filter((m) => m.role !== "system")
      .map((m) => ({
        role: m.role === "assistant" ? "model" : "user",
        parts: [{ text: m.content }],
      }));
    return {
      ...(systemText ? { systemInstruction: { parts: [{ text: systemText }] } } : {}),
      contents: contents.length > 0 ? contents : [{ role: "user", parts: [{ text: "Hello" }] }],
      generationConfig: {
        maxOutputTokens: options.maxTokens,
        temperature: options.temperature,
      },
    };
  }

  const payload: Record<string, unknown> = {
    model: endpoint.model,
    stream: options.stream,
    max_tokens: options.maxTokens,
    temperature: options.temperature,
    messages: options.messages,
  };
  if (options.stream && STREAM_USAGE_CAPABLE_PROVIDERS.has(endpoint.provider)) {
    payload.stream_options = { include_usage: true };
  }
  return payload;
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
  const preferred = cleanModelRef(options.preferredModelId);

  if (
    preferred.startsWith("custom:") &&
    (options.keys.customBaseUrl?.trim() || options.keys.customEndpoints?.some((e) => e.baseUrl?.trim())) &&
    !catalog.some((m) => m.id === preferred)
  ) {
    catalog.unshift({
      id: preferred,
      provider: "custom",
      label: preferred,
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
    preferred.includes("/") &&
    !preferred.startsWith("ollama/") &&
    !preferred.startsWith("ollama:") &&
    options.keys.openrouterKey?.trim() &&
    !catalog.some((m) => m.id === preferred)
  ) {
    catalog.unshift({
      id: preferred,
      provider: "openrouter",
      label: preferred,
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
  } else if (
    preferred &&
    !preferred.startsWith("ollama/") &&
    !preferred.startsWith("ollama:") &&
    preferred.startsWith("gemini-") &&
    options.keys.geminiKey?.trim() &&
    !catalog.some((m) => m.id === preferred)
  ) {
    catalog.unshift({
      id: preferred,
      provider: "gemini",
      label: preferred,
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
    });
  }

  const selection = selectModelRoute({
    mode: options.mode,
    preferredModelId: preferred || undefined,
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

/**
 * Resolves the target model ID and fallback policy using strict priority:
 * explicit taskModelId -> customAgentModelId -> userSettings.preferences.roleModels[roleId] -> userSettings.defaultModelId
 */
export function resolveExecutionModel(input: {
  taskModelId?: string | null;
  customAgentModelId?: string | null;
  roleId?: string | null;
  preferredModelId?: string | null;
  mode?: RoutingMode;
  fallbackPolicy?: FallbackPolicy;
  userSettings?: GatewayUserSettingsLike | null;
}): ResolvedExecutionModel {
  const rawPolicy =
    input.fallbackPolicy ??
    input.userSettings?.fallbackPolicy ??
    input.userSettings?.preferences?.fallbackPolicy ??
    "auto";
  const parsedPolicy = FallbackPolicySchema.safeParse(rawPolicy);
  const fallbackPolicy: FallbackPolicy = parsedPolicy.success ? parsedPolicy.data : "auto";
  const routingMode: RoutingMode = input.mode ?? input.userSettings?.defaultRoutingMode ?? "smart";

  const taskModel = cleanModelRef(input.taskModelId);
  const agentModel = cleanModelRef(input.customAgentModelId);
  const roleModel = input.roleId
    ? cleanModelRef(input.userSettings?.preferences?.roleModels?.[input.roleId])
    : "";
  const userDefault = cleanModelRef(input.userSettings?.defaultModelId);
  const preferred = cleanModelRef(input.preferredModelId);

  let modelId: string | undefined;
  let source: ResolvedExecutionModel["source"] = "router";
  if (taskModel) {
    modelId = taskModel;
    source = "task";
  } else if (agentModel) {
    modelId = agentModel;
    source = "custom_agent";
  } else if (roleModel) {
    modelId = roleModel;
    source = "role";
  } else if (userDefault) {
    modelId = userDefault;
    source = "user_default";
  } else if (preferred) {
    modelId = preferred;
    source = "preferred";
  }

  return {
    modelId,
    source,
    routingMode,
    fallbackPolicy,
    allowCloud: fallbackPolicy !== "local_only",
    allowOllama: fallbackPolicy !== "cloud_only",
  };
}

export function isRetryableGatewayStatus(status: number): boolean {
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

function isOllamaModelId(modelId?: string): boolean {
  if (!modelId) return false;
  return modelId.startsWith("ollama:") || modelId.startsWith("ollama/");
}

function stripOllamaPrefix(modelId: string): string {
  return modelId.replace(/^ollama[:/]/, "").trim();
}

function estimatePromptTokens(messages: readonly GatewayCompletionMessage[]): number {
  const chars = messages.reduce((sum, m) => sum + m.content.length, 0);
  return Math.max(1, Math.ceil(chars / 4));
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("Aborted"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("Aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function combineSignals(a?: AbortSignal, b?: AbortSignal): { signal?: AbortSignal; cleanup: () => void } {
  if (!a && !b) return { signal: undefined, cleanup: () => {} };
  if (a && !b) return { signal: a, cleanup: () => {} };
  if (!a && b) return { signal: b, cleanup: () => {} };
  const ac = new AbortController();
  const abort = () => ac.abort();
  if (a!.aborted || b!.aborted) {
    ac.abort();
    return { signal: ac.signal, cleanup: () => {} };
  }
  a!.addEventListener("abort", abort, { once: true });
  b!.addEventListener("abort", abort, { once: true });
  return {
    signal: ac.signal,
    cleanup: () => {
      a!.removeEventListener("abort", abort);
      b!.removeEventListener("abort", abort);
    },
  };
}

type SseOrJsonFrame =
  | { kind: "sse"; event?: string; data: string }
  | { kind: "json"; payload: unknown };

async function* parseSseOrJson(res: Response): AsyncGenerator<SseOrJsonFrame> {
  const contentType = res.headers.get("content-type")?.toLowerCase() ?? "";
  if (!res.body || contentType.includes("application/json")) {
    const payload = (await res.json()) as unknown;
    yield { kind: "json", payload };
    return;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let currentEvent: string | undefined;
  let mode: "undecided" | "sse" | "json" = contentType.includes("text/event-stream")
    ? "sse"
    : "undecided";

  const processLine = (rawLine: string): SseOrJsonFrame | null => {
    const line = rawLine.replace(/\r$/, "");
    if (line === "") {
      currentEvent = undefined;
      return null;
    }
    if (line.startsWith(":")) return null;
    if (line.startsWith("event:")) {
      currentEvent = line.slice(6).trim();
      return null;
    }
    if (line.startsWith("data:")) {
      return { kind: "sse", event: currentEvent, data: line.slice(5).trim() };
    }
    return null;
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      if (mode === "undecided") {
        const trimmedStart = buffer.trimStart();
        if (!trimmedStart) continue;
        mode = trimmedStart.startsWith("{") || trimmedStart.startsWith("[") ? "json" : "sse";
      }

      if (mode === "json") {
        continue;
      }

      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const rawLine of lines) {
        const parsed = processLine(rawLine);
        if (parsed) yield parsed;
      }
    }

    buffer += decoder.decode();
    if (mode === "undecided") {
      const trimmedStart = buffer.trimStart();
      if (!trimmedStart) return;
      mode = trimmedStart.startsWith("{") || trimmedStart.startsWith("[") ? "json" : "sse";
    }

    if (mode === "json") {
      const payload = JSON.parse(buffer.trim()) as unknown;
      yield { kind: "json", payload };
      return;
    }

    if (buffer.trim()) {
      for (const rawLine of buffer.split("\n")) {
        const parsed = processLine(rawLine);
        if (parsed) yield parsed;
      }
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* ignore */
    }
  }
}

async function* streamOpenAiCompatibleResponse(
  res: Response,
  messages: readonly GatewayCompletionMessage[],
): AsyncGenerator<GatewayStreamChunk> {
  const estPrompt = estimatePromptTokens(messages);
  let textLen = 0;
  let promptTokens = 0;
  let completionTokens = 0;
  let hasProviderUsage = false;

  const extractOpenAiSingleJson = function* (raw: unknown): Generator<GatewayStreamChunk> {
    const payload = raw as {
      choices?: {
        message?: { content?: string; reasoning?: string; reasoning_content?: string };
        delta?: { content?: string; reasoning?: string; reasoning_content?: string };
      }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
      error?: { message?: string } | string;
    };
    if (payload?.error) {
      const errMsg = typeof payload.error === "string" ? payload.error : payload.error.message;
      if (errMsg) throw new Error(redactSecrets(errMsg));
    }
    const choice = payload?.choices?.[0];
    const msg = choice?.message ?? choice?.delta;
    const reasoning = msg?.reasoning ?? msg?.reasoning_content;
    if (reasoning) {
      textLen += reasoning.length;
      yield { type: "reasoning", text: reasoning };
    }
    const text = typeof msg?.content === "string" ? msg.content : "";
    if (text) {
      textLen += text.length;
      yield { type: "delta", text };
    }
    if (
      typeof payload?.usage?.prompt_tokens === "number" &&
      typeof payload?.usage?.completion_tokens === "number"
    ) {
      promptTokens = payload.usage.prompt_tokens;
      completionTokens = payload.usage.completion_tokens;
      hasProviderUsage = true;
    }
  };

  for await (const frame of parseSseOrJson(res)) {
    if (frame.kind === "json") {
      yield* extractOpenAiSingleJson(frame.payload);
      break;
    }
    if (!frame.data || frame.data === "[DONE]") continue;
    let json: {
      choices?: {
        delta?: {
          content?: string | null;
          reasoning?: string | null;
          reasoning_content?: string | null;
        };
      }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
      error?: { message?: string } | string;
    };
    try {
      json = JSON.parse(frame.data);
    } catch {
      continue;
    }
    if (json.error) {
      const msg = typeof json.error === "string" ? json.error : json.error.message;
      throw new Error(redactSecrets(msg || "Provider stream error."));
    }
    if (json.usage) {
      if (typeof json.usage.prompt_tokens === "number") {
        promptTokens = json.usage.prompt_tokens;
        hasProviderUsage = true;
      }
      if (typeof json.usage.completion_tokens === "number") {
        completionTokens = json.usage.completion_tokens;
        hasProviderUsage = true;
      }
    }
    const delta = json.choices?.[0]?.delta;
    const reasoning = delta?.reasoning ?? delta?.reasoning_content;
    if (typeof reasoning === "string" && reasoning.length > 0) {
      textLen += reasoning.length;
      yield { type: "reasoning", text: reasoning };
    }
    if (typeof delta?.content === "string" && delta.content.length > 0) {
      textLen += delta.content.length;
      yield { type: "delta", text: delta.content };
    }
  }

  const finalPrompt = hasProviderUsage ? promptTokens : estPrompt;
  const finalComp = hasProviderUsage ? completionTokens : Math.ceil(textLen / 4);
  yield {
    type: "usage",
    promptTokens: finalPrompt,
    completionTokens: finalComp,
    totalTokens: finalPrompt + finalComp,
    source: hasProviderUsage ? "provider" : "estimated",
  };
}

async function* streamAnthropicResponse(
  res: Response,
  messages: readonly GatewayCompletionMessage[],
): AsyncGenerator<GatewayStreamChunk> {
  const estPrompt = estimatePromptTokens(messages);
  let textLen = 0;
  let promptTokens = 0;
  let completionTokens = 0;
  let hasProviderUsage = false;

  const extractAnthropicSingleJson = function* (raw: unknown): Generator<GatewayStreamChunk> {
    const payload = raw as {
      content?: { type?: string; text?: string; thinking?: string }[];
      usage?: { input_tokens?: number; output_tokens?: number };
      error?: { message?: string };
    };
    if (payload?.error?.message) {
      throw new Error(redactSecrets(payload.error.message));
    }
    for (const block of payload?.content ?? []) {
      if (block.type === "thinking" && block.thinking) {
        textLen += block.thinking.length;
        yield { type: "reasoning", text: block.thinking };
      } else if (block.type === "text" && block.text) {
        textLen += block.text.length;
        yield { type: "delta", text: block.text };
      }
    }
    if (
      typeof payload?.usage?.input_tokens === "number" &&
      typeof payload?.usage?.output_tokens === "number"
    ) {
      promptTokens = payload.usage.input_tokens;
      completionTokens = payload.usage.output_tokens;
      hasProviderUsage = true;
    }
  };

  for await (const frame of parseSseOrJson(res)) {
    if (frame.kind === "json") {
      yield* extractAnthropicSingleJson(frame.payload);
      break;
    }
    if (!frame.data || frame.data === "[DONE]") continue;
    let json: {
      type?: string;
      message?: { usage?: { input_tokens?: number; output_tokens?: number } };
      delta?: { type?: string; text?: string; thinking?: string; stop_reason?: string };
      usage?: { input_tokens?: number; output_tokens?: number };
      error?: { message?: string };
    };
    try {
      json = JSON.parse(frame.data);
    } catch {
      continue;
    }
    const eventType = json.type ?? frame.event;
    if (eventType === "error" || json.error?.message) {
      throw new Error(redactSecrets(json.error?.message || "Anthropic stream error."));
    }
    if (eventType === "message_start" && json.message?.usage) {
      if (typeof json.message.usage.input_tokens === "number") {
        promptTokens = json.message.usage.input_tokens;
        hasProviderUsage = true;
      }
      if (typeof json.message.usage.output_tokens === "number") {
        completionTokens = json.message.usage.output_tokens;
        hasProviderUsage = true;
      }
    } else if (eventType === "content_block_delta" && json.delta) {
      if (json.delta.type === "thinking_delta" && json.delta.thinking) {
        textLen += json.delta.thinking.length;
        yield { type: "reasoning", text: json.delta.thinking };
      } else if (json.delta.type === "text_delta" && json.delta.text) {
        textLen += json.delta.text.length;
        yield { type: "delta", text: json.delta.text };
      }
    } else if (eventType === "message_delta" && json.usage) {
      if (typeof json.usage.input_tokens === "number") {
        promptTokens = json.usage.input_tokens;
        hasProviderUsage = true;
      }
      if (typeof json.usage.output_tokens === "number") {
        completionTokens = json.usage.output_tokens;
        hasProviderUsage = true;
      }
    }
  }

  const finalPrompt = hasProviderUsage ? promptTokens : estPrompt;
  const finalComp = hasProviderUsage ? completionTokens : Math.ceil(textLen / 4);
  yield {
    type: "usage",
    promptTokens: finalPrompt,
    completionTokens: finalComp,
    totalTokens: finalPrompt + finalComp,
    source: hasProviderUsage ? "provider" : "estimated",
  };
}

async function* streamGeminiResponse(
  res: Response,
  messages: readonly GatewayCompletionMessage[],
): AsyncGenerator<GatewayStreamChunk> {
  const estPrompt = estimatePromptTokens(messages);
  let textLen = 0;
  let promptTokens = 0;
  let completionTokens = 0;
  let hasProviderUsage = false;

  const extractGeminiJson = function* (json: {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string; thought?: boolean }> };
    }>;
    usageMetadata?: {
      promptTokenCount?: number;
      candidatesTokenCount?: number;
      totalTokenCount?: number;
    };
    error?: { message?: string };
  }): Generator<GatewayStreamChunk> {
    if (json.error?.message) {
      throw new Error(redactSecrets(json.error.message));
    }
    const parts = json.candidates?.[0]?.content?.parts ?? [];
    for (const part of parts) {
      if (typeof part.text === "string" && part.text.length > 0) {
        textLen += part.text.length;
        if (part.thought) {
          yield { type: "reasoning", text: part.text };
        } else {
          yield { type: "delta", text: part.text };
        }
      }
    }
    if (json.usageMetadata) {
      if (typeof json.usageMetadata.promptTokenCount === "number") {
        promptTokens = json.usageMetadata.promptTokenCount;
        hasProviderUsage = true;
      }
      if (typeof json.usageMetadata.candidatesTokenCount === "number") {
        completionTokens = json.usageMetadata.candidatesTokenCount;
        hasProviderUsage = true;
      } else if (typeof json.usageMetadata.totalTokenCount === "number") {
        completionTokens = Math.max(0, json.usageMetadata.totalTokenCount - promptTokens);
        hasProviderUsage = true;
      }
    }
  };

  for await (const frame of parseSseOrJson(res)) {
    if (frame.kind === "json") {
      yield* extractGeminiJson(frame.payload as Parameters<typeof extractGeminiJson>[0]);
      break;
    }
    if (!frame.data || frame.data === "[DONE]") continue;
    let json: Parameters<typeof extractGeminiJson>[0];
    try {
      json = JSON.parse(frame.data);
    } catch {
      continue;
    }
    yield* extractGeminiJson(json);
  }

  const finalPrompt = hasProviderUsage ? promptTokens : estPrompt;
  const finalComp = hasProviderUsage ? completionTokens : Math.ceil(textLen / 4);
  yield {
    type: "usage",
    promptTokens: finalPrompt,
    completionTokens: finalComp,
    totalTokens: finalPrompt + finalComp,
    source: hasProviderUsage ? "provider" : "estimated",
  };
}

async function* streamOllamaChat(options: {
  baseUrl: string;
  model: string;
  messages: readonly GatewayCompletionMessage[];
  maxTokens?: number;
  temperature?: number;
  ollamaOptions?: GatewayExecuteInput["ollamaOptions"];
  timeoutMs: number;
  fetchImpl: typeof fetch;
  signal?: AbortSignal;
  fallbackFrom?: string;
  onAttempt?: () => void;
}): AsyncGenerator<GatewayStreamChunk> {
  const normalizedBase = normalizeOllamaBaseUrl(options.baseUrl);
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), options.timeoutMs);
  const combined = combineSignals(options.signal, ac.signal);

  const payload: Record<string, unknown> = {
    model: options.model,
    stream: true,
    messages: options.messages.map((m) => ({ role: m.role, content: m.content })),
    options: {
      ...(typeof options.ollamaOptions?.num_ctx === "number" ? { num_ctx: options.ollamaOptions.num_ctx } : {}),
      ...(typeof options.temperature === "number" ? { temperature: options.temperature } : {}),
      ...(typeof (options.ollamaOptions?.num_predict ?? options.maxTokens) === "number"
        ? { num_predict: options.ollamaOptions?.num_predict ?? options.maxTokens }
        : {}),
    },
  };
  if (options.ollamaOptions?.keep_alive) {
    payload.keep_alive = options.ollamaOptions.keep_alive;
  }

  try {
    options.onAttempt?.();
    const res = await options.fetchImpl(`${normalizedBase}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      signal: combined.signal,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(formatOllamaError(new Error(`HTTP ${res.status} ${errText}`), options.model));
    }

    yield {
      type: "meta",
      provider: "ollama",
      model: options.model,
      ...(options.fallbackFrom ? { fallbackFrom: options.fallbackFrom } : {}),
    };

    const estPrompt = estimatePromptTokens(options.messages);
    let textLen = 0;
    let promptTokens = 0;
    let completionTokens = 0;
    let hasProviderUsage = false;

    const contentType = res.headers.get("content-type")?.toLowerCase() ?? "";
    if (!res.body || contentType.includes("application/json")) {
      const data = (await res.json()) as {
        message?: { content?: string; thinking?: string };
        prompt_eval_count?: number;
        eval_count?: number;
        error?: string;
      };
      if (data.error) throw new Error(formatOllamaError(new Error(data.error), options.model));
      if (data.message?.thinking) {
        textLen += data.message.thinking.length;
        yield { type: "reasoning", text: data.message.thinking };
      }
      if (data.message?.content) {
        textLen += data.message.content.length;
        yield { type: "delta", text: data.message.content };
      }
      if (typeof data.prompt_eval_count === "number") {
        promptTokens = data.prompt_eval_count;
        hasProviderUsage = true;
      }
      if (typeof data.eval_count === "number") {
        completionTokens = data.eval_count;
        hasProviderUsage = true;
      }
      const finalPrompt = hasProviderUsage ? promptTokens : estPrompt;
      const finalComp = hasProviderUsage ? completionTokens : Math.ceil(textLen / 4);
      yield {
        type: "usage",
        promptTokens: finalPrompt,
        completionTokens: finalComp,
        totalTokens: finalPrompt + finalComp,
        source: hasProviderUsage ? "provider" : "estimated",
      };
      return;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let unparsed = "";

    const parseChunkJson = function* (rawJson: string): Generator<GatewayStreamChunk> {
      const line = rawJson.trim();
      if (!line) return;
      const chunk = JSON.parse(line) as {
        message?: { content?: string; thinking?: string };
        prompt_eval_count?: number;
        eval_count?: number;
        error?: string;
      };
      if (chunk.error) {
        throw new Error(formatOllamaError(new Error(chunk.error), options.model));
      }
      if (chunk.message?.thinking) {
        textLen += chunk.message.thinking.length;
        yield { type: "reasoning", text: chunk.message.thinking };
      }
      if (chunk.message?.content) {
        textLen += chunk.message.content.length;
        yield { type: "delta", text: chunk.message.content };
      }
      if (typeof chunk.prompt_eval_count === "number") {
        promptTokens = chunk.prompt_eval_count;
        hasProviderUsage = true;
      }
      if (typeof chunk.eval_count === "number") {
        completionTokens = chunk.eval_count;
        hasProviderUsage = true;
      }
    };

    const parseChunkLine = function* (rawLine: string): Generator<GatewayStreamChunk> {
      const line = rawLine.trim();
      if (!line) return;
      if (unparsed) {
        unparsed += `\n${line}`;
        try {
          const out = [...parseChunkJson(unparsed)];
          unparsed = "";
          yield* out;
        } catch (err) {
          if (!(err instanceof SyntaxError)) throw err;
        }
        return;
      }
      try {
        yield* parseChunkJson(line);
      } catch (err) {
        if (err instanceof SyntaxError && line.startsWith("{")) {
          unparsed = line;
          return;
        }
        if (!(err instanceof SyntaxError)) throw err;
      }
    };

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const rawLine of lines) {
          yield* parseChunkLine(rawLine);
        }
      }
      buffer += decoder.decode();
      if (buffer.trim()) {
        for (const rawLine of buffer.split("\n")) {
          yield* parseChunkLine(rawLine);
        }
      }
      if (unparsed.trim()) {
        try {
          yield* parseChunkJson(unparsed);
        } catch (err) {
          if (!(err instanceof SyntaxError)) throw err;
        }
      }
    } finally {
      try {
        reader.releaseLock();
      } catch {
        /* ignore */
      }
    }

    const finalPrompt = hasProviderUsage ? promptTokens : estPrompt;
    const finalComp = hasProviderUsage ? completionTokens : Math.ceil(textLen / 4);
    yield {
      type: "usage",
      promptTokens: finalPrompt,
      completionTokens: finalComp,
      totalTokens: finalPrompt + finalComp,
      source: hasProviderUsage ? "provider" : "estimated",
    };
  } catch (err) {
    throw new Error(formatOllamaError(err, options.model));
  } finally {
    clearTimeout(timer);
    combined.cleanup();
  }
}

async function resolveHealthyOllamaTarget(options: {
  baseUrl?: string;
  preferredTag?: string;
  defaultModel?: string;
  fallbackModel?: string;
  fetchImpl: typeof fetch;
}): Promise<{ baseUrl: string; model: string } | null> {
  const baseUrl = options.baseUrl?.trim();
  if (!baseUrl) return null;
  const status = await detectOllamaStatus(baseUrl, { fetchImpl: options.fetchImpl, timeoutMs: 3000 });
  if (!status.ok) return null;

  const preferred = options.preferredTag?.trim() || "";
  const defaultM = options.defaultModel?.trim() ? stripOllamaPrefix(options.defaultModel) : "";
  const fallbackM = options.fallbackModel?.trim() ? stripOllamaPrefix(options.fallbackModel) : "";
  const running = status.runningModels[0]?.name || status.runningModels[0]?.model || "";
  const firstCompletion = status.tags.find((t) => t.capabilities.completion)?.name || status.tags[0]?.name || "";

  const chosen = preferred || defaultM || fallbackM || running || firstCompletion;
  if (!chosen) return null;
  return { baseUrl: status.baseUrl, model: chosen };
}

export async function* streamGatewayCompletion(
  input: GatewayExecuteInput,
  options?: { signal?: AbortSignal; sql?: SqlClient },
): AsyncGenerator<GatewayStreamChunk> {
  const fetchFn = input.fetchImpl ?? fetch;
  const timeoutMs = input.timeoutMs ?? 25_000;
  const maxRetries = Math.max(0, input.maxRetriesPerEndpoint ?? 2);
  const retryBaseDelayMs = Math.max(0, input.retryBaseDelayMs ?? 150);

  const combinedTop = combineSignals(options?.signal, input.signal);
  const externalSignal = combinedTop.signal;

  try {
    let keys = input.keys;
    if (!keys) {
      if (input.userId) {
        const { loadMergedGatewayKeys } = await import("./provider-vault.server.ts");
        const sql = options?.sql ?? ((await import("@/lib/db").then((m) => m.getSql())) as SqlClient);
        keys = await loadMergedGatewayKeys(sql, input.userId, undefined, input.userSettings);
      } else {
        keys = {};
      }
    }

    const resolved = resolveExecutionModel({
      taskModelId: input.taskModelId,
      customAgentModelId: input.customAgentModelId,
      roleId: input.roleId,
      preferredModelId: input.preferredModelId,
      mode: input.mode,
      fallbackPolicy: input.fallbackPolicy,
      userSettings: input.userSettings,
    });

    const ollamaBaseUrl =
      keys.ollamaBaseUrl?.trim() ||
      input.userSettings?.preferences?.ollamaBaseUrl?.trim() ||
      (resolved.fallbackPolicy === "local_only" ? DEFAULT_OLLAMA_BASE_URL : undefined);

    const ollamaOptions = {
      num_ctx: input.ollamaOptions?.num_ctx ?? input.userSettings?.preferences?.ollamaNumCtx,
      num_predict: input.ollamaOptions?.num_predict ?? input.userSettings?.preferences?.ollamaNumPredict,
      keep_alive: input.ollamaOptions?.keep_alive ?? input.userSettings?.preferences?.ollamaKeepAlive,
    };

    const explicitOllama = isOllamaModelId(resolved.modelId);
    if (explicitOllama && !resolved.allowOllama) {
      throw new Error("Fallback policy is set to cloud_only; local Ollama models are disabled.");
    }

    // Policy: local_only enforces Ollama and never invokes cloud providers
    if (resolved.fallbackPolicy === "local_only") {
      const preferredTag = explicitOllama && resolved.modelId ? stripOllamaPrefix(resolved.modelId) : "";
      const target = await resolveHealthyOllamaTarget({
        baseUrl: ollamaBaseUrl ?? DEFAULT_OLLAMA_BASE_URL,
        preferredTag,
        defaultModel: keys.ollamaDefaultModel ?? input.userSettings?.preferences?.ollamaDefaultModel,
        fallbackModel: keys.ollamaFallbackModel ?? input.userSettings?.preferences?.ollamaFallbackModel,
        fetchImpl: fetchFn,
      });
      if (!target) {
        throw new Error(
          "Fallback policy is local_only, but no healthy Ollama runtime or installed model was detected.",
        );
      }
      const fallbackFrom =
        resolved.modelId && !explicitOllama ? resolved.modelId : undefined;
      yield* streamOllamaChat({
        baseUrl: target.baseUrl,
        model: target.model,
        messages: input.messages,
        maxTokens: input.maxTokens,
        temperature: input.temperature,
        ollamaOptions,
        timeoutMs,
        fetchImpl: fetchFn,
        signal: externalSignal,
        fallbackFrom,
        onAttempt: input.onAttempt,
      });
      return;
    }

    // Explicit ollama:<model> / ollama/<model> target
    if (explicitOllama && resolved.modelId) {
      const tag = stripOllamaPrefix(resolved.modelId);
      const base = ollamaBaseUrl || DEFAULT_OLLAMA_BASE_URL;
      try {
        yield* streamOllamaChat({
          baseUrl: base,
          model: tag,
          messages: input.messages,
          maxTokens: input.maxTokens,
          temperature: input.temperature,
          ollamaOptions,
          timeoutMs,
          fetchImpl: fetchFn,
          signal: externalSignal,
          onAttempt: input.onAttempt,
        });
        return;
      } catch (err) {
        const cloudChain = resolved.allowCloud
          ? resolveGatewayChain({
              mode: resolved.routingMode,
              taskComplexity: input.taskComplexity,
              requirements: input.requirements,
              catalog: input.catalog,
              keys,
            })
          : [];
        if (cloudChain.length === 0) {
          throw err;
        }
        // Fall through to cloud chain with fallbackFrom = "ollama"
        let lastErr = err instanceof Error ? err.message : "Ollama request failed.";
        for (const endpoint of cloudChain) {
          for (let retry = 0; retry <= maxRetries; retry++) {
            const ac = new AbortController();
            const timer = setTimeout(() => ac.abort(), timeoutMs);
            const merged = combineSignals(externalSignal, ac.signal);
            try {
              input.onAttempt?.();
              const res = await fetchFn(endpoint.url, {
                method: "POST",
                headers: endpoint.headers,
                signal: merged.signal,
                body: JSON.stringify(
                  buildProviderRequestPayload(endpoint, {
                    messages: input.messages,
                    stream: true,
                    maxTokens: input.maxTokens ?? 2000,
                    temperature: input.temperature ?? 0.35,
                  }),
                ),
              });
              if (!res.ok) {
                const detail = redactSecrets(await res.text().catch(() => "")).slice(0, 180);
                lastErr = `${endpoint.provider}:${endpoint.model} HTTP ${res.status}${detail ? ` (${detail})` : ""}`;
                if (isRetryableGatewayStatus(res.status) && retry < maxRetries) {
                  await sleepWithAbort(Math.min(4000, retryBaseDelayMs * 2 ** retry), externalSignal);
                  continue;
                }
                break;
              }
              yield {
                type: "meta",
                provider: endpoint.provider,
                model: endpoint.descriptor.id,
                fallbackFrom: `ollama:${tag}`,
              };
              if (endpoint.protocol === "anthropic") {
                yield* streamAnthropicResponse(res, input.messages);
              } else if (endpoint.protocol === "gemini") {
                yield* streamGeminiResponse(res, input.messages);
              } else {
                yield* streamOpenAiCompatibleResponse(res, input.messages);
              }
              return;
            } catch (cloudErr) {
              if (externalSignal?.aborted) throw cloudErr;
              lastErr = redactSecrets(cloudErr instanceof Error ? cloudErr.message : "Network error");
              if (retry < maxRetries) {
                await sleepWithAbort(Math.min(4000, retryBaseDelayMs * 2 ** retry), externalSignal);
                continue;
              }
            } finally {
              clearTimeout(timer);
              merged.cleanup();
            }
          }
        }
        throw new Error(redactSecrets(lastErr));
      }
    }

    const cloudChain = resolved.allowCloud
      ? resolveGatewayChain({
          mode: resolved.routingMode,
          preferredModelId: resolved.modelId,
          taskComplexity: input.taskComplexity,
          requirements: input.requirements,
          catalog: input.catalog,
          keys,
        })
      : [];

    let lastError = "No configured model provider endpoint matches the active routing request.";
    let primaryFailedFrom: string | undefined =
      cloudChain.length === 0 && resolved.modelId ? resolved.modelId : undefined;

    for (let epIdx = 0; epIdx < cloudChain.length; epIdx++) {
      const endpoint = cloudChain[epIdx];
      let emittedToken = false;

      for (let retry = 0; retry <= maxRetries; retry++) {
        const ac = new AbortController();
        const timer = setTimeout(() => ac.abort(), timeoutMs);
        const merged = combineSignals(externalSignal, ac.signal);
        try {
          input.onAttempt?.();
          const res = await fetchFn(endpoint.url, {
            method: "POST",
            headers: endpoint.headers,
            signal: merged.signal,
            body: JSON.stringify(
              buildProviderRequestPayload(endpoint, {
                messages: input.messages,
                stream: true,
                maxTokens: input.maxTokens ?? 2000,
                temperature: input.temperature ?? 0.35,
              }),
            ),
          });

          if (!res.ok) {
            const detail = redactSecrets(await res.text().catch(() => "")).slice(0, 180);
            lastError = `${endpoint.provider}:${endpoint.model} HTTP ${res.status}${detail ? ` (${detail})` : ""}`;
            if (!primaryFailedFrom) primaryFailedFrom = `${endpoint.provider}:${endpoint.descriptor.id}`;
            if (isRetryableGatewayStatus(res.status) && retry < maxRetries) {
              const retryAfter = Number(res.headers.get("retry-after") ?? "");
              const delay =
                Number.isFinite(retryAfter) && retryAfter > 0 && retryAfter <= 5
                  ? retryAfter * 1000
                  : Math.min(4000, retryBaseDelayMs * 2 ** retry);
              await sleepWithAbort(delay, externalSignal);
              continue;
            }
            break;
          }

          yield {
            type: "meta",
            provider: endpoint.provider,
            model: endpoint.descriptor.id,
            ...(epIdx > 0 && primaryFailedFrom ? { fallbackFrom: primaryFailedFrom } : {}),
          };

          const inner =
            endpoint.protocol === "anthropic"
              ? streamAnthropicResponse(res, input.messages)
              : endpoint.protocol === "gemini"
                ? streamGeminiResponse(res, input.messages)
                : streamOpenAiCompatibleResponse(res, input.messages);

          for await (const chunk of inner) {
            if (chunk.type === "delta" || chunk.type === "reasoning") {
              emittedToken = true;
            }
            yield chunk;
          }
          return;
        } catch (err) {
          if (externalSignal?.aborted) throw err;
          lastError = redactSecrets(err instanceof Error ? err.message : "Network error");
          if (!primaryFailedFrom) primaryFailedFrom = `${endpoint.provider}:${endpoint.descriptor.id}`;
          if (emittedToken) {
            throw new Error(lastError);
          }
          if (retry < maxRetries) {
            await sleepWithAbort(Math.min(4000, retryBaseDelayMs * 2 ** retry), externalSignal);
            continue;
          }
        } finally {
          clearTimeout(timer);
          merged.cleanup();
        }
      }
    }

    // Hybrid / Auto fallback to healthy Ollama when cloud providers are unconfigured or failed
    if (resolved.allowOllama && ollamaBaseUrl) {
      const target = await resolveHealthyOllamaTarget({
        baseUrl: ollamaBaseUrl,
        defaultModel: keys.ollamaDefaultModel ?? input.userSettings?.preferences?.ollamaDefaultModel,
        fallbackModel: keys.ollamaFallbackModel ?? input.userSettings?.preferences?.ollamaFallbackModel,
        fetchImpl: fetchFn,
      });
      if (target) {
        yield* streamOllamaChat({
          baseUrl: target.baseUrl,
          model: target.model,
          messages: input.messages,
          maxTokens: input.maxTokens,
          temperature: input.temperature,
          ollamaOptions,
          timeoutMs,
          fetchImpl: fetchFn,
          signal: externalSignal,
          fallbackFrom: primaryFailedFrom ?? (cloudChain[0] ? `${cloudChain[0].provider}:${cloudChain[0].descriptor.id}` : "cloud"),
          onAttempt: input.onAttempt,
        });
        return;
      }
    }

    throw new Error(redactSecrets(lastError));
  } finally {
    combinedTop.cleanup();
  }
}

export async function verifyOllamaFallbackReady(
  baseUrl?: string,
  fetchImpl?: typeof fetch,
): Promise<{ ready: boolean; model?: string }> {
  const target = await resolveHealthyOllamaTarget({
    baseUrl: baseUrl || DEFAULT_OLLAMA_BASE_URL,
    fetchImpl: fetchImpl ?? fetch,
  });
  return target ? { ready: true, model: target.model } : { ready: false };
}

export function getProviderDescriptorForModel(
  modelId: string,
  catalog: readonly ModelDescriptor[] = DEFAULT_MODEL_CATALOG,
): ModelDescriptor | undefined {
  return catalog.find((m) => m.id === modelId);
}

export function isProviderInCatalog(
  provider: ModelProviderId,
  catalog: readonly ModelDescriptor[] = DEFAULT_MODEL_CATALOG,
): boolean {
  return catalog.some((m) => m.provider === provider);
}

export { OllamaProvider };
