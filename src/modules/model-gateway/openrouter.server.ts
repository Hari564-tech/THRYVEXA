import { maskApiKey, redactSecrets } from "../security/redact.ts";
import { DEFAULT_MODEL_CATALOG } from "./registry.ts";
import { OPENROUTER_API_BASE, type ModelDescriptor } from "./types.ts";

export interface OpenRouterRawModel {
  id?: unknown;
  name?: unknown;
  context_length?: unknown;
  pricing?: {
    prompt?: unknown;
    completion?: unknown;
  };
  architecture?: {
    modality?: unknown;
    input_modalities?: unknown;
  };
  supported_parameters?: unknown;
  top_provider?: {
    max_completion_tokens?: unknown;
  };
}

export interface OpenRouterKeyTestResult {
  ok: boolean;
  maskedKey: string;
  label?: string;
  isFreeTier?: boolean;
  limitRemainingUsd?: number | null;
  usageUsd?: number;
  modelCount?: number;
  error?: string;
}

export interface OpenRouterCatalogResult {
  models: ModelDescriptor[];
  liveSynced: boolean;
  liveCount: number;
  error?: string;
}

function parsePer1MUsd(rawPerToken: unknown): number {
  const num = typeof rawPerToken === "string" ? Number.parseFloat(rawPerToken) : Number(rawPerToken);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Number((num * 1_000_000).toFixed(4));
}

function inferTier(id: string, promptPer1M: number, completionPer1M: number): ModelDescriptor["tier"] {
  const lower = id.toLowerCase();
  if (promptPer1M === 0 && completionPer1M === 0) return "fast";
  if (
    lower.includes("opus") ||
    lower.includes("sonnet-4") ||
    lower.includes("gpt-4o") ||
    lower.includes("gpt-5") ||
    lower.includes("o1") ||
    lower.includes("o3") ||
    lower.includes("r1")
  ) {
    return "flagship";
  }
  if (lower.includes("mini") || lower.includes("flash") || lower.includes("haiku") || lower.includes("8b")) {
    return "fast";
  }
  return promptPer1M >= 2.5 ? "flagship" : "balanced";
}

export function normalizeOpenRouterModel(raw: OpenRouterRawModel): ModelDescriptor | null {
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  if (!id) return null;

  const label = typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : id;
  const promptPer1MUsd = parsePer1MUsd(raw.pricing?.prompt);
  const completionPer1MUsd = parsePer1MUsd(raw.pricing?.completion);
  const isFreeTier = promptPer1MUsd === 0 && completionPer1MUsd === 0;

  const params = Array.isArray(raw.supported_parameters)
    ? raw.supported_parameters.filter((p): p is string => typeof p === "string")
    : [];
  const modalities = Array.isArray(raw.architecture?.input_modalities)
    ? raw.architecture.input_modalities.filter((m): m is string => typeof m === "string")
    : [];
  const modalityStr = typeof raw.architecture?.modality === "string" ? raw.architecture.modality : "";

  const contextWindow =
    typeof raw.context_length === "number" && Number.isFinite(raw.context_length) && raw.context_length > 0
      ? Math.round(raw.context_length)
      : 32_768;
  const maxOut =
    typeof raw.top_provider?.max_completion_tokens === "number" &&
    Number.isFinite(raw.top_provider.max_completion_tokens) &&
    raw.top_provider.max_completion_tokens > 0
      ? Math.round(raw.top_provider.max_completion_tokens)
      : Math.min(16_384, Math.max(4_096, Math.floor(contextWindow / 4)));

  return {
    id,
    provider: "openrouter",
    label,
    tier: inferTier(id, promptPer1MUsd, completionPer1MUsd),
    capabilities: {
      streaming: true,
      toolCalling: params.includes("tools") || params.includes("tool_choice"),
      structuredOutput: params.includes("structured_outputs") || params.includes("response_format"),
      vision: modalities.includes("image") || modalityStr.includes("image"),
      reasoning: params.includes("reasoning") || params.includes("include_reasoning") || /r1|o1|o3|think/i.test(id),
      contextWindow,
      maxOutputTokens: maxOut,
    },
    pricing: {
      promptPer1MUsd,
      completionPer1MUsd,
      isFreeTier,
    },
    available: true,
    source: "openrouter_live",
  };
}

export function mergeModelCatalogs(
  liveModels: readonly ModelDescriptor[],
  curated: readonly ModelDescriptor[] = DEFAULT_MODEL_CATALOG,
): ModelDescriptor[] {
  const byId = new Map<string, ModelDescriptor>();
  for (const m of liveModels) {
    byId.set(m.id, m);
  }
  for (const m of curated) {
    if (!byId.has(m.id)) {
      byId.set(m.id, m);
    }
  }
  return Array.from(byId.values());
}

export function buildOpenRouterHeaders(apiKey?: string): Record<string, string> {
  const headers: Record<string, string> = {
    "HTTP-Referer": "https://thryvexa.local",
    "X-Title": "THRYVEXA",
  };
  if (apiKey?.trim()) {
    headers.Authorization = `Bearer ${apiKey.trim()}`;
  }
  return headers;
}

export async function listOpenRouterModels(options?: {
  apiKey?: string;
  limit?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<OpenRouterCatalogResult> {
  const fetchFn = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? 8_000;
  const limit = Math.max(10, Math.min(250, options?.limit ?? 120));

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);

  try {
    const res = await fetchFn(`${OPENROUTER_API_BASE}/models`, {
      method: "GET",
      headers: buildOpenRouterHeaders(options?.apiKey),
      signal: ac.signal,
    });
    if (!res.ok) {
      return {
        models: [...DEFAULT_MODEL_CATALOG],
        liveSynced: false,
        liveCount: 0,
        error: redactSecrets(`OpenRouter catalog returned HTTP ${res.status}`),
      };
    }

    const body = (await res.json()) as { data?: OpenRouterRawModel[] };
    const rawList = Array.isArray(body?.data) ? body.data : [];
    const normalized = rawList
      .map(normalizeOpenRouterModel)
      .filter((item): item is ModelDescriptor => Boolean(item));

    // Balance curated flagship/coding models and free-tier models within display cap
    const curatedSet = new Set(DEFAULT_MODEL_CATALOG.map((m) => m.id));
    const prioritized = normalized
      .sort((a, b) => {
        const aCurated = curatedSet.has(a.id) ? 1 : 0;
        const bCurated = curatedSet.has(b.id) ? 1 : 0;
        if (aCurated !== bCurated) return bCurated - aCurated;
        if (a.capabilities.toolCalling !== b.capabilities.toolCalling) {
          return b.capabilities.toolCalling ? 1 : -1;
        }
        if (a.pricing.isFreeTier !== b.pricing.isFreeTier) return a.pricing.isFreeTier ? -1 : 1;
        return b.capabilities.contextWindow - a.capabilities.contextWindow;
      })
      .slice(0, limit);

    return {
      models: mergeModelCatalogs(prioritized, DEFAULT_MODEL_CATALOG),
      liveSynced: prioritized.length > 0,
      liveCount: normalized.length,
    };
  } catch (err) {
    return {
      models: [...DEFAULT_MODEL_CATALOG],
      liveSynced: false,
      liveCount: 0,
      error: redactSecrets(err instanceof Error ? err.message : "Failed to reach OpenRouter catalog."),
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function testOpenRouterKey(
  rawApiKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<OpenRouterKeyTestResult> {
  const key = rawApiKey.trim();
  const maskedKey = maskApiKey(key);
  if (!key || key.length < 10) {
    return { ok: false, maskedKey, error: "Provide a valid OpenRouter API key." };
  }

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 8_000);
  try {
    const res = await fetchImpl(`${OPENROUTER_API_BASE}/key`, {
      method: "GET",
      headers: buildOpenRouterHeaders(key),
      signal: ac.signal,
    });

    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      const safeDetail = redactSecrets(detail).slice(0, 160);
      return {
        ok: false,
        maskedKey,
        error:
          res.status === 401 || res.status === 403
            ? "Invalid or revoked OpenRouter API key."
            : safeDetail || `OpenRouter rejected key validation (${res.status}).`,
      };
    }

    const payload = (await res.json().catch(() => ({}))) as {
      data?: {
        label?: string;
        is_free_tier?: boolean;
        limit_remaining?: number | null;
        usage?: number;
      };
    };

    return {
      ok: true,
      maskedKey,
      label: typeof payload?.data?.label === "string" ? payload.data.label : "OpenRouter Key",
      isFreeTier: Boolean(payload?.data?.is_free_tier),
      limitRemainingUsd:
        typeof payload?.data?.limit_remaining === "number" ? payload.data.limit_remaining : null,
      usageUsd: typeof payload?.data?.usage === "number" ? payload.data.usage : 0,
    };
  } catch (err) {
    return {
      ok: false,
      maskedKey,
      error: redactSecrets(err instanceof Error ? err.message : "Unable to reach OpenRouter."),
    };
  } finally {
    clearTimeout(timer);
  }
}
