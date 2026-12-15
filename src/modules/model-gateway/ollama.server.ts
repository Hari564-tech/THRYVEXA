import { z } from "zod";
import { redactSecrets } from "../security/redact.ts";
import type {
  LLMProvider,
  OllamaLifecycleStatus,
  OllamaRunningModelInfo,
  ProviderChatOptions,
  ProviderChatResult,
  ProviderMessage,
  ProviderModelDetail,
  ProviderModelInfo,
  ProviderToolCall,
  ProviderToolDefinition,
  PullProgressEvent,
} from "./provider.ts";

export const DEFAULT_OLLAMA_BASE_URL = "http://127.0.0.1:11434";

export const OllamaStructuredToolSchema = z.union([
  z.object({
    tool: z.string().min(1),
    args: z.record(z.string(), z.unknown()).default({}),
  }),
  z.object({
    final: z.string(),
  }),
]);

export interface OllamaConnectionStatus {
  ok: boolean;
  baseUrl: string;
  version?: string;
  latencyMs: number;
  modelsCount: number;
  runningModels?: OllamaRunningModelInfo[];
  error?: string;
}

export function normalizeOllamaBaseUrl(raw?: string): string {
  const input = (raw ?? "").trim() || DEFAULT_OLLAMA_BASE_URL;
  let parsed: URL;
  try {
    parsed = new URL(input);
  } catch {
    throw new Error("Invalid Ollama Base URL. Use http://127.0.0.1:11434 or a valid http(s) URL.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Ollama Base URL must use http:// or https://.");
  }
  return parsed.toString().replace(/\/+$/, "");
}

export function formatOllamaError(err: unknown, modelName?: string): string {
  const raw = redactSecrets(err instanceof Error ? err.message : String(err ?? "Ollama request failed."));
  const lower = raw.toLowerCase();
  if (
    lower.includes("econnrefused") ||
    lower.includes("fetch failed") ||
    lower.includes("connect") ||
    lower.includes("enotfound")
  ) {
    return "Ollama not running or unreachable at configured Base URL. Start Ollama (`ollama serve`) and test connection.";
  }
  if (lower.includes("model") && (lower.includes("not found") || lower.includes("404"))) {
    return `Model not found${modelName ? `: ${modelName}` : ""}. Pull it in Settings -> Models & Ollama first.`;
  }
  if (lower.includes("out of memory") || lower.includes("cuda") || lower.includes("oom") || lower.includes("allocate")) {
    return "Out of memory in Ollama: reduce num_ctx, num_predict, or maxParallelAgents in Settings -> Models & Ollama.";
  }
  if (lower.includes("402") || lower.includes("payment required") || lower.includes("credits")) {
    return `Ollama remote model${modelName ? ` (${modelName})` : ""} requires Ollama Cloud credits. Pull a free local model (e.g. qwen2.5-coder:7b) or switch models in Settings -> Models & Ollama.`;
  }
  if (lower.includes("abort") || lower.includes("timeout")) {
    return "Ollama request timed out. Increase request timeout or pick a smaller local model.";
  }
  return raw.slice(0, 260);
}

interface RawOllamaTagModel {
  name?: string;
  model?: string;
  size?: number;
  digest?: string;
  modified_at?: string;
  details?: {
    family?: string;
    parameter_size?: string;
    quantization_level?: string;
    context_length?: number;
  };
  capabilities?: string[];
}

interface RawOllamaPsModel {
  name?: string;
  model?: string;
  size?: number;
  size_vram?: number;
  digest?: string;
  expires_at?: string;
  context_length?: number;
  details?: {
    family?: string;
    parameter_size?: string;
    quantization_level?: string;
    context_length?: number;
  };
}

function mapRawTagModel(m: RawOllamaTagModel): ProviderModelInfo {
  const name = m.name || m.model || "unknown";
  const caps = Array.isArray(m.capabilities) ? m.capabilities : [];
  const toolsCap = caps.includes("tools");
  const thinkingCap = caps.includes("thinking");
  const embeddingCap = caps.includes("embedding") || name.toLowerCase().includes("embed");
  return {
    name,
    provider: "ollama",
    sizeBytes: typeof m.size === "number" ? m.size : undefined,
    digest: m.digest,
    modifiedAt: m.modified_at,
    family: m.details?.family,
    parameterSize: m.details?.parameter_size,
    quantization: m.details?.quantization_level,
    contextLength: m.details?.context_length ?? 8192,
    capabilities: {
      completion: !embeddingCap,
      tools: toolsCap,
      thinking: thinkingCap,
      embedding: embeddingCap,
    },
  };
}

function mapRawPsModel(m: RawOllamaPsModel): OllamaRunningModelInfo {
  const name = m.name || m.model || "unknown";
  return {
    name,
    model: m.model || name,
    sizeBytes: typeof m.size === "number" ? m.size : 0,
    sizeVramBytes: typeof m.size_vram === "number" ? m.size_vram : 0,
    digest: m.digest,
    expiresAt: m.expires_at,
    contextLength: m.context_length ?? m.details?.context_length,
    family: m.details?.family,
    parameterSize: m.details?.parameter_size,
    quantization: m.details?.quantization_level,
  };
}

export class OllamaProvider implements LLMProvider {
  readonly id = "ollama";
  readonly baseUrl: string;
  readonly fetchImpl: typeof fetch;
  readonly defaultTimeoutMs: number;

  constructor(options?: {
    baseUrl?: string;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
  }) {
    this.baseUrl = normalizeOllamaBaseUrl(options?.baseUrl);
    this.fetchImpl = options?.fetchImpl ?? fetch;
    this.defaultTimeoutMs = Math.max(3000, Math.min(300_000, options?.timeoutMs ?? 60_000));
  }

  private async fetchWithTimeout(
    path: string,
    init: RequestInit,
    timeoutMs = this.defaultTimeoutMs,
    externalSignal?: AbortSignal,
  ): Promise<Response> {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    const onAbort = () => ac.abort();
    externalSignal?.addEventListener("abort", onAbort);
    try {
      return await this.fetchImpl(`${this.baseUrl}${path}`, {
        ...init,
        signal: ac.signal,
      });
    } finally {
      clearTimeout(timer);
      externalSignal?.removeEventListener("abort", onAbort);
    }
  }

  async testConnection(): Promise<OllamaConnectionStatus> {
    const started = Date.now();
    try {
      const [verRes, tagsRes, psRes] = await Promise.all([
        this.fetchWithTimeout("/api/version", { method: "GET" }, 5000),
        this.fetchWithTimeout("/api/tags", { method: "GET" }, 5000),
        this.fetchWithTimeout("/api/ps", { method: "GET" }, 5000).catch(() => null),
      ]);
      if (!tagsRes.ok) {
        return {
          ok: false,
          baseUrl: this.baseUrl,
          latencyMs: Date.now() - started,
          modelsCount: 0,
          runningModels: [],
          error: `Ollama HTTP ${tagsRes.status}`,
        };
      }
      const verJson = verRes.ok
        ? ((await verRes.json().catch(() => ({}))) as { version?: string })
        : {};
      const tagsJson = (await tagsRes.json().catch(() => ({ models: [] }))) as {
        models?: RawOllamaTagModel[];
      };
      const psJson =
        psRes && psRes.ok
          ? ((await psRes.json().catch(() => ({ models: [] }))) as { models?: RawOllamaPsModel[] })
          : { models: [] };
      const runningModels = Array.isArray(psJson.models) ? psJson.models.map(mapRawPsModel) : [];
      return {
        ok: true,
        baseUrl: this.baseUrl,
        version: verJson.version || "connected",
        latencyMs: Date.now() - started,
        modelsCount: Array.isArray(tagsJson.models) ? tagsJson.models.length : 0,
        runningModels,
      };
    } catch (err) {
      return {
        ok: false,
        baseUrl: this.baseUrl,
        latencyMs: Date.now() - started,
        modelsCount: 0,
        runningModels: [],
        error: formatOllamaError(err),
      };
    }
  }

  async listRunningModels(): Promise<OllamaRunningModelInfo[]> {
    try {
      const res = await this.fetchWithTimeout("/api/ps", { method: "GET" }, 5000);
      if (!res.ok) {
        if (res.status === 404) return [];
        throw new Error(`Ollama /api/ps HTTP ${res.status}`);
      }
      const data = (await res.json().catch(() => ({ models: [] }))) as { models?: RawOllamaPsModel[] };
      return Array.isArray(data.models) ? data.models.map(mapRawPsModel) : [];
    } catch (err) {
      throw new Error(formatOllamaError(err));
    }
  }

  async listModels(): Promise<ProviderModelInfo[]> {
    try {
      const res = await this.fetchWithTimeout("/api/tags", { method: "GET" }, 8000);
      if (!res.ok) {
        throw new Error(`Ollama /api/tags HTTP ${res.status}`);
      }
      const data = (await res.json()) as { models?: RawOllamaTagModel[] };
      const raw = Array.isArray(data.models) ? data.models : [];

      const mapped = await Promise.all(
        raw.slice(0, 50).map(async (m): Promise<ProviderModelInfo> => {
          const name = m.name || m.model || "unknown";
          const caps = Array.isArray(m.capabilities) ? m.capabilities : [];
          let contextLength = m.details?.context_length;
          let toolsCap = caps.includes("tools");
          let thinkingCap = caps.includes("thinking");
          let embeddingCap = caps.includes("embedding") || name.toLowerCase().includes("embed");

          if (!caps.length || !contextLength) {
            try {
              const info = await this.getModelInfo(name);
              contextLength = contextLength ?? info.contextLength;
              toolsCap = toolsCap || info.capabilities.tools;
              thinkingCap = thinkingCap || info.capabilities.thinking;
              embeddingCap = embeddingCap || info.capabilities.embedding;
            } catch {
              /* /api/show best-effort enrichment */
            }
          }

          return {
            name,
            provider: "ollama",
            sizeBytes: typeof m.size === "number" ? m.size : undefined,
            digest: m.digest,
            modifiedAt: m.modified_at,
            family: m.details?.family,
            parameterSize: m.details?.parameter_size,
            quantization: m.details?.quantization_level,
            contextLength: contextLength ?? 8192,
            capabilities: {
              completion: !embeddingCap,
              tools: toolsCap,
              thinking: thinkingCap,
              embedding: embeddingCap,
            },
          };
        }),
      );

      return mapped;
    } catch (err) {
      throw new Error(formatOllamaError(err));
    }
  }

  async getModelInfo(name: string): Promise<ProviderModelDetail> {
    const clean = name.trim();
    if (!clean) throw new Error("Model name is required.");
    try {
      const res = await this.fetchWithTimeout(
        "/api/show",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ model: clean }),
        },
        6000,
      );
      if (!res.ok) {
        const body = await res.text().catch(() => "");
        throw new Error(`HTTP ${res.status} ${body}`);
      }
      const data = (await res.json()) as {
        template?: string;
        capabilities?: string[];
        details?: {
          family?: string;
          parameter_size?: string;
          quantization_level?: string;
        };
        model_info?: Record<string, unknown>;
      };

      const caps = Array.isArray(data.capabilities) ? data.capabilities : [];
      let contextLength = 8192;
      if (data.model_info && typeof data.model_info === "object") {
        for (const [k, v] of Object.entries(data.model_info)) {
          if (k.endsWith("context_length") && typeof v === "number" && v > 0) {
            contextLength = v;
            break;
          }
        }
      }
      const isEmbed = caps.includes("embedding") || clean.toLowerCase().includes("embed");

      return {
        name: clean,
        provider: "ollama",
        family: data.details?.family,
        parameterSize: data.details?.parameter_size,
        quantization: data.details?.quantization_level,
        contextLength,
        template: data.template,
        rawDetails: data.model_info,
        capabilities: {
          completion: !isEmbed,
          tools: caps.includes("tools"),
          thinking: caps.includes("thinking"),
          embedding: isEmbed,
        },
      };
    } catch (err) {
      throw new Error(formatOllamaError(err, clean));
    }
  }

  async chat(messages: ProviderMessage[], opts: ProviderChatOptions): Promise<ProviderChatResult> {
    const started = Date.now();
    const timeoutMs = opts.options?.timeoutMs ?? this.defaultTimeoutMs;
    const stream = opts.stream !== false;

    const payload: Record<string, unknown> = {
      model: opts.model,
      stream,
      messages: messages.map((m) => ({
        role: m.role,
        content: m.content,
        ...(m.tool_calls?.length
          ? {
              tool_calls: m.tool_calls.map((tc) => ({
                function: { name: tc.name, arguments: tc.arguments },
              })),
            }
          : {}),
      })),
      options: {
        ...(typeof opts.options?.num_ctx === "number" ? { num_ctx: opts.options.num_ctx } : {}),
        ...(typeof opts.options?.temperature === "number" ? { temperature: opts.options.temperature } : {}),
        ...(typeof opts.options?.top_p === "number" ? { top_p: opts.options.top_p } : {}),
        ...(typeof opts.options?.num_predict === "number" ? { num_predict: opts.options.num_predict } : {}),
        ...(typeof opts.options?.seed === "number" ? { seed: opts.options.seed } : {}),
      },
    };
    if (opts.options?.keep_alive) payload.keep_alive = opts.options.keep_alive;
    if (opts.format) payload.format = opts.format;
    if (opts.tools?.length) {
      payload.tools = opts.tools.map((t) => ({
        type: "function",
        function: {
          name: t.name,
          description: t.description,
          parameters: t.parameters,
        },
      }));
    }

    try {
      const res = await this.fetchWithTimeout(
        "/api/chat",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
        },
        timeoutMs,
        opts.signal,
      );

      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        return {
          ok: false,
          provider: "ollama",
          model: opts.model,
          text: "",
          toolCalls: [],
          usedStructuredFallback: false,
          promptTokens: 0,
          completionTokens: 0,
          latencyMs: Date.now() - started,
          error: formatOllamaError(new Error(`HTTP ${res.status} ${errText}`), opts.model),
        };
      }

      if (!stream || !res.body) {
        const data = (await res.json()) as {
          message?: {
            content?: string;
            thinking?: string;
            tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: unknown } }>;
          };
          prompt_eval_count?: number;
          eval_count?: number;
        };
        const text = data.message?.content ?? "";
        const toolCalls = normalizeOllamaToolCalls(data.message?.tool_calls);
        return {
          ok: true,
          provider: "ollama",
          model: opts.model,
          text,
          thinking: data.message?.thinking,
          toolCalls,
          usedStructuredFallback: false,
          promptTokens: Number(data.prompt_eval_count) || Math.ceil(messages.map((m) => m.content.length).join("").length / 4),
          completionTokens: Number(data.eval_count) || Math.ceil(text.length / 4),
          latencyMs: Date.now() - started,
        };
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let text = "";
      let thinking = "";
      const toolCalls: ProviderToolCall[] = [];
      let promptTokens = 0;
      let completionTokens = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line) continue;
          let chunk: {
            message?: {
              content?: string;
              thinking?: string;
              tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: unknown } }>;
            };
            prompt_eval_count?: number;
            eval_count?: number;
          };
          try {
            chunk = JSON.parse(line);
          } catch {
            continue;
          }
          if (chunk.message?.thinking) {
            thinking += chunk.message.thinking;
            opts.onDelta?.({ thinking: chunk.message.thinking });
          }
          if (chunk.message?.content) {
            text += chunk.message.content;
            opts.onDelta?.({ text: chunk.message.content });
          }
          if (Array.isArray(chunk.message?.tool_calls)) {
            toolCalls.push(...normalizeOllamaToolCalls(chunk.message.tool_calls));
          }
          if (typeof chunk.prompt_eval_count === "number") promptTokens = chunk.prompt_eval_count;
          if (typeof chunk.eval_count === "number") completionTokens = chunk.eval_count;
        }
      }

      return {
        ok: true,
        provider: "ollama",
        model: opts.model,
        text,
        thinking: thinking || undefined,
        toolCalls,
        usedStructuredFallback: false,
        promptTokens: promptTokens || Math.ceil(messages.reduce((s, m) => s + m.content.length, 0) / 4),
        completionTokens: completionTokens || Math.ceil(text.length / 4),
        latencyMs: Date.now() - started,
      };
    } catch (err) {
      return {
        ok: false,
        provider: "ollama",
        model: opts.model,
        text: "",
        toolCalls: [],
        usedStructuredFallback: false,
        promptTokens: 0,
        completionTokens: 0,
        latencyMs: Date.now() - started,
        error: formatOllamaError(err, opts.model),
      };
    }
  }

  async embed(texts: string[], model = "nomic-embed-text"): Promise<number[][]> {
    if (texts.length === 0) return [];
    try {
      const res = await this.fetchWithTimeout(
        "/api/embed",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ model, input: texts }),
        },
        30_000,
      );
      if (!res.ok) {
        const body = await res.text().catch(() => "");
        throw new Error(`HTTP ${res.status} ${body}`);
      }
      const data = (await res.json()) as { embeddings?: number[][] };
      if (!Array.isArray(data.embeddings)) {
        throw new Error("Ollama /api/embed returned invalid embeddings payload.");
      }
      return data.embeddings;
    } catch (err) {
      throw new Error(formatOllamaError(err, model));
    }
  }

  async pullModel(
    name: string,
    onProgress?: (ev: PullProgressEvent) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    const clean = name.trim();
    if (!clean) throw new Error("Model name is required.");
    const res = await this.fetchWithTimeout(
      "/api/pull",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: clean, stream: true }),
      },
      300_000,
      signal,
    );
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(formatOllamaError(new Error(`HTTP ${res.status} ${body}`), clean));
    }
    if (!res.body) return;
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split("\n");
      buf = lines.pop() ?? "";
      for (const raw of lines) {
        const line = raw.trim();
        if (!line) continue;
        try {
          const item = JSON.parse(line) as {
            status?: string;
            digest?: string;
            total?: number;
            completed?: number;
            error?: string;
          };
          if (item.error) throw new Error(item.error);
          const percent =
            typeof item.total === "number" && item.total > 0 && typeof item.completed === "number"
              ? Math.min(100, Math.round((item.completed / item.total) * 100))
              : undefined;
          onProgress?.({
            status: item.status ?? "pulling",
            digest: item.digest,
            total: item.total,
            completed: item.completed,
            percent,
          });
        } catch (err) {
          if (err instanceof Error && !err.message.includes("JSON")) throw err;
        }
      }
    }
    if (buf.trim()) {
      try {
        const item = JSON.parse(buf.trim()) as {
          status?: string;
          digest?: string;
          total?: number;
          completed?: number;
          error?: string;
        };
        if (item.error) throw new Error(item.error);
        const percent =
          typeof item.total === "number" && item.total > 0 && typeof item.completed === "number"
            ? Math.min(100, Math.round((item.completed / item.total) * 100))
            : undefined;
        onProgress?.({
          status: item.status ?? "pulling",
          digest: item.digest,
          total: item.total,
          completed: item.completed,
          percent,
        });
      } catch (err) {
        if (err instanceof Error && !err.message.includes("JSON")) throw err;
      }
    }
  }

  async deleteModel(name: string): Promise<void> {
    const clean = name.trim();
    if (!clean) throw new Error("Model name is required.");
    try {
      const res = await this.fetchWithTimeout(
        "/api/delete",
        {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ model: clean }),
        },
        15_000,
      );
      if (!res.ok) {
        const body = await res.text().catch(() => "");
        throw new Error(`HTTP ${res.status} ${body}`);
      }
    } catch (err) {
      throw new Error(formatOllamaError(err, clean));
    }
  }
}

/**
 * Probes Ollama `/api/version`, `/api/tags`, and `/api/ps` (currently loaded VRAM models)
 * to return a complete native lifecycle status snapshot.
 */
export async function detectOllamaStatus(
  baseUrl?: string,
  options?: { fetchImpl?: typeof fetch; timeoutMs?: number },
): Promise<OllamaLifecycleStatus> {
  const started = Date.now();
  let normalized: string;
  try {
    normalized = normalizeOllamaBaseUrl(baseUrl);
  } catch (err) {
    return {
      ok: false,
      baseUrl: (baseUrl ?? "").trim() || DEFAULT_OLLAMA_BASE_URL,
      latencyMs: Date.now() - started,
      modelsCount: 0,
      tags: [],
      runningModels: [],
      error: err instanceof Error ? err.message : "Invalid Ollama Base URL.",
    };
  }

  const provider = new OllamaProvider({
    baseUrl: normalized,
    fetchImpl: options?.fetchImpl,
    timeoutMs: options?.timeoutMs ?? 5000,
  });
  const fetchFn = provider.fetchImpl;
  const timeoutMs = options?.timeoutMs ?? 5000;

  const timedGet = async (path: string): Promise<Response> => {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      return await fetchFn(`${normalized}${path}`, { method: "GET", signal: ac.signal });
    } finally {
      clearTimeout(timer);
    }
  };

  try {
    const [verRes, tagsRes, psRes] = await Promise.all([
      timedGet("/api/version").catch(() => null),
      timedGet("/api/tags"),
      timedGet("/api/ps").catch(() => null),
    ]);

    if (!tagsRes.ok) {
      return {
        ok: false,
        baseUrl: normalized,
        latencyMs: Date.now() - started,
        modelsCount: 0,
        tags: [],
        runningModels: [],
        error: `Ollama HTTP ${tagsRes.status}`,
      };
    }

    const verJson =
      verRes && verRes.ok
        ? ((await verRes.json().catch(() => ({}))) as { version?: string })
        : {};
    const tagsJson = (await tagsRes.json().catch(() => ({ models: [] }))) as {
      models?: RawOllamaTagModel[];
    };
    const psJson =
      psRes && psRes.ok
        ? ((await psRes.json().catch(() => ({ models: [] }))) as { models?: RawOllamaPsModel[] })
        : { models: [] };

    const tags = Array.isArray(tagsJson.models) ? tagsJson.models.map(mapRawTagModel) : [];
    const runningModels = Array.isArray(psJson.models) ? psJson.models.map(mapRawPsModel) : [];

    return {
      ok: true,
      baseUrl: normalized,
      version: verJson.version || "connected",
      latencyMs: Date.now() - started,
      modelsCount: tags.length,
      tags,
      runningModels,
    };
  } catch (err) {
    return {
      ok: false,
      baseUrl: normalized,
      latencyMs: Date.now() - started,
      modelsCount: 0,
      tags: [],
      runningModels: [],
      error: formatOllamaError(err),
    };
  }
}

export async function pullOllamaModel(
  baseUrl: string | undefined,
  model: string,
  onProgress?: (ev: PullProgressEvent) => void,
  signal?: AbortSignal,
  options?: { fetchImpl?: typeof fetch; timeoutMs?: number },
): Promise<void> {
  const provider = new OllamaProvider({
    baseUrl,
    fetchImpl: options?.fetchImpl,
    timeoutMs: options?.timeoutMs ?? 300_000,
  });
  await provider.pullModel(model, onProgress, signal);
}

export async function deleteOllamaModel(
  baseUrl: string | undefined,
  model: string,
  options?: { fetchImpl?: typeof fetch; timeoutMs?: number },
): Promise<{ ok: boolean; model: string }> {
  const provider = new OllamaProvider({
    baseUrl,
    fetchImpl: options?.fetchImpl,
    timeoutMs: options?.timeoutMs ?? 15_000,
  });
  await provider.deleteModel(model);
  return { ok: true, model: model.trim() };
}

function normalizeOllamaToolCalls(
  raw?: Array<{ id?: string; function?: { name?: string; arguments?: unknown } }>,
): ProviderToolCall[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => {
      const name = item?.function?.name?.trim();
      if (!name) return null;
      const argsRaw = item.function?.arguments;
      const args: Record<string, unknown> =
        argsRaw && typeof argsRaw === "object" && !Array.isArray(argsRaw)
          ? (argsRaw as Record<string, unknown>)
          : {};
      return { id: item.id, name, arguments: args } as ProviderToolCall;
    })
    .filter((x): x is ProviderToolCall => Boolean(x));
}

/**
 * Executes chat with automatic structured JSON tool-calling fallback when a model
 * lacks native `tools` support (Section 4.3). Retries invalid JSON with schema repair up to 3 times.
 */
export async function chatWithToolFallback(
  provider: LLMProvider,
  opts: {
    model: string;
    messages: ProviderMessage[];
    tools: ProviderToolDefinition[];
    supportsNativeTools: boolean;
    runtimeOptions?: ProviderChatOptions["options"];
    signal?: AbortSignal;
  },
): Promise<ProviderChatResult> {
  if (opts.supportsNativeTools || opts.tools.length === 0) {
    return provider.chat(opts.messages, {
      model: opts.model,
      tools: opts.tools,
      options: opts.runtimeOptions,
      stream: true,
      signal: opts.signal,
    });
  }

  const toolGuide = opts.tools
    .map((t) => `- ${t.name}: ${t.description} schema=${JSON.stringify(t.parameters)}`)
    .join("\n");

  const structuredSchema: Record<string, unknown> = {
    type: "object",
    oneOf: [
      {
        type: "object",
        properties: {
          tool: { type: "string", enum: opts.tools.map((t) => t.name) },
          args: { type: "object" },
        },
        required: ["tool", "args"],
      },
      {
        type: "object",
        properties: { final: { type: "string" } },
        required: ["final"],
      },
    ],
  };

  const working: ProviderMessage[] = [
    {
      role: "system",
      content: [
        "Respond ONLY with valid JSON matching ONE of:",
        '1) {"tool":"<tool_name>","args":{...}}',
        '2) {"final":"<final response>"}',
        "Available tools:",
        toolGuide,
      ].join("\n"),
    },
    ...opts.messages,
  ];

  let lastResult: ProviderChatResult | null = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const res = await provider.chat(working, {
      model: opts.model,
      format: structuredSchema,
      options: opts.runtimeOptions,
      stream: false,
      signal: opts.signal,
    });
    lastResult = res;
    if (!res.ok) return { ...res, usedStructuredFallback: true };

    const cleaned = res.text
      .trim()
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```$/i, "")
      .trim();
    try {
      const parsedJson = JSON.parse(cleaned) as unknown;
      const checked = OllamaStructuredToolSchema.safeParse(parsedJson);
      if (checked.success) {
        const parsed = checked.data;
        if ("tool" in parsed) {
          const toolName = parsed.tool;
          const toolExists = opts.tools.some((t) => t.name === toolName);
          if (!toolExists) {
            throw new Error(`Unknown tool "${toolName}". Allowed: ${opts.tools.map((t) => t.name).join(", ")}`);
          }
          return {
            ...res,
            usedStructuredFallback: true,
            toolCalls: [{ name: toolName, arguments: parsed.args }],
          };
        }
        return {
          ...res,
          text: parsed.final,
          toolCalls: [],
          usedStructuredFallback: true,
        };
      }
      throw new Error(checked.error.issues.map((i) => i.message).join("; "));
    } catch (parseErr) {
      const msg = parseErr instanceof Error ? parseErr.message : "Invalid JSON tool payload.";
      working.push({ role: "assistant", content: res.text });
      working.push({
        role: "user",
        content: `Schema validation error: ${msg}. Return ONLY valid JSON matching {"tool":"...","args":{...}} or {"final":"..."}.`,
      });
    }
  }

  return (
    lastResult ?? {
      ok: false,
      provider: provider.id,
      model: opts.model,
      text: "",
      toolCalls: [],
      usedStructuredFallback: true,
      promptTokens: 0,
      completionTokens: 0,
      latencyMs: 0,
      error: "Structured tool fallback failed after 3 repair attempts.",
    }
  );
}
