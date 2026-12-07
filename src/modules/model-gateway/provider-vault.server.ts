import dns from "node:dns/promises";
import net from "node:net";
import { env } from "@/lib/env.server";
import { isPrivateOrMetadataIp } from "@/modules/browser-tools/qa.server";
import { maskApiKey, redactSecrets } from "@/modules/security/redact";
import { decryptVaultJson, encryptVaultJson } from "@/modules/security/vault.server";
import { extractOpenRouterByokKey, type CloudProviderName, type GatewayKeys } from "./executor.server";
import { OllamaProvider } from "./ollama.server";
import { testOpenRouterKey } from "./openrouter.server";
import type { ModelProviderId } from "./types";

export interface ProviderSql {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
}

export interface ProviderMetadata {
  id: Exclude<ModelProviderId, "local">;
  label: string;
  defaultModelId: string;
  placeholder: string;
  keyHint: string;
  requiresBaseUrl?: boolean;
  localRuntime?: boolean;
}

export const PROVIDER_CATALOG: readonly ProviderMetadata[] = [
  {
    id: "openrouter",
    label: "OpenRouter (300+ Models)",
    defaultModelId: "openrouter/auto",
    placeholder: "sk-or-v1-...",
    keyHint: "Multi-model router including Claude, GPT, DeepSeek, Qwen Free tiers",
  },
  {
    id: "openai",
    label: "OpenAI",
    defaultModelId: "gpt-4.1",
    placeholder: "sk-proj-...",
    keyHint: "GPT-4.1, GPT-4o, GPT-4o Mini direct API",
  },
  {
    id: "anthropic",
    label: "Anthropic Claude Direct",
    defaultModelId: "claude-sonnet-4-20250514",
    placeholder: "sk-ant-api03-...",
    keyHint: "Claude Sonnet 4 and Claude 3.5 Haiku via Messages API",
  },
  {
    id: "gemini",
    label: "Google Gemini",
    defaultModelId: "gemini-flash",
    placeholder: "AIza...",
    keyHint: "Gemini 2.5 Flash via Google AI Studio OpenAI-compatible API",
  },
  {
    id: "groq",
    label: "Groq LPU",
    defaultModelId: "groq-gpt-120b",
    placeholder: "gsk_...",
    keyHint: "Ultra-fast GPT-OSS 120B and Qwen3 32B inference",
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    defaultModelId: "deepseek-chat",
    placeholder: "sk-...",
    keyHint: "DeepSeek V3 Chat and DeepSeek R1 Reasoner",
  },
  {
    id: "xai",
    label: "xAI Grok (BYOK)",
    defaultModelId: "grok-3",
    placeholder: "xai-...",
    keyHint: "Grok 3 using your personal BYOK key",
  },
  {
    id: "mistral",
    label: "Mistral AI",
    defaultModelId: "mistral-large-latest",
    placeholder: "mistral API key...",
    keyHint: "Mistral Large and Codestral 256K",
  },
  {
    id: "together",
    label: "Together AI",
    defaultModelId: "meta-llama/Llama-3.3-70B-Instruct-Turbo",
    placeholder: "tgp_v1_...",
    keyHint: "Llama 3.3 70B Turbo and open-weight models",
  },
  {
    id: "fireworks",
    label: "Fireworks AI",
    defaultModelId: "accounts/fireworks/models/deepseek-v3p1",
    placeholder: "fw_...",
    keyHint: "High-throughput serverless DeepSeek/Llama endpoints",
  },
  {
    id: "perplexity",
    label: "Perplexity Sonar",
    defaultModelId: "sonar-pro",
    placeholder: "pplx-...",
    keyHint: "Live web-grounded Sonar Pro search responses",
  },
  {
    id: "cohere",
    label: "Cohere",
    defaultModelId: "command-a-03-2025",
    placeholder: "cohere key...",
    keyHint: "Command A enterprise RAG & tool-use model",
  },
  {
    id: "ollama",
    label: "Ollama (Local / Self-Hosted)",
    defaultModelId: "ollama/qwen2.5-coder:7b",
    placeholder: "http://127.0.0.1:11434",
    keyHint: "100% offline GGUF local inference (configured via Models & Ollama)",
    localRuntime: true,
  },
  {
    id: "custom",
    label: "Custom OpenAI-Compatible",
    defaultModelId: "custom-model",
    placeholder: "Optional Bearer key (LM Studio / vLLM / LiteLLM)",
    keyHint: "Any https:// or localhost OpenAI-compatible `/v1` base URL",
    requiresBaseUrl: true,
  },
] as const;

export function isValidProviderId(id: string): id is Exclude<ModelProviderId, "local"> {
  return PROVIDER_CATALOG.some((p) => p.id === id);
}

export async function validateCustomProviderUrl(rawUrl: string): Promise<string> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error("Invalid custom provider base URL.");
  }
  const proto = parsed.protocol.toLowerCase();
  const host = parsed.hostname.replace(/^\[(.*)\]$/, "$1").toLowerCase();
  const isLoopback = host === "localhost" || host === "127.0.0.1" || host === "::1";
  if (proto !== "https:" && !(proto === "http:" && isLoopback)) {
    throw new Error("Custom provider endpoints must use https:// (or http://localhost / 127.0.0.1).");
  }
  if (!isLoopback) {
    if (host.endsWith(".local") || host.endsWith(".internal") || host === "metadata.google.internal") {
      throw new Error(`Blocked internal custom provider host "${host}".`);
    }
    if (net.isIP(host)) {
      if (isPrivateOrMetadataIp(host)) throw new Error(`Blocked private custom provider IP "${host}".`);
    } else {
      const records = await dns.lookup(host, { all: true }).catch(() => []);
      if (records.length === 0 || records.some((r) => isPrivateOrMetadataIp(r.address))) {
        throw new Error(`Custom provider host "${host}" must resolve to public IPs.`);
      }
    }
  }
  return parsed.toString().replace(/\/+$/, "");
}

export async function verifyProviderCredentials(input: {
  providerId: Exclude<ModelProviderId, "local">;
  apiKey?: string;
  baseUrl?: string;
  customModel?: string;
  fetchImpl?: typeof fetch;
}): Promise<{ ok: boolean; status: "connected" | "configured" | "error"; detail: string }> {
  const fetchFn = input.fetchImpl ?? fetch;
  const key = input.apiKey?.trim() ?? "";

  if (input.providerId === "ollama") {
    const url = input.baseUrl?.trim() || "http://127.0.0.1:11434";
    const res = await new OllamaProvider({ baseUrl: url, fetchImpl: fetchFn, timeoutMs: 2500 }).testConnection();
    return res.ok
      ? { ok: true, status: "connected", detail: `Connected to Ollama (${res.modelsCount ?? 0} local models)` }
      : { ok: false, status: "error", detail: res.error || "Ollama server unreachable." };
  }

  if (input.providerId === "custom") {
    if (!input.baseUrl?.trim()) {
      return { ok: false, status: "error", detail: "Custom OpenAI-compatible base URL is required." };
    }
    const cleanBase = await validateCustomProviderUrl(input.baseUrl);
    const probeUrl = `${cleanBase}/models`;
    try {
      const res = await fetchFn(probeUrl, {
        method: "GET",
        headers: key ? { Authorization: `Bearer ${key}` } : undefined,
        signal: AbortSignal.timeout(8000),
      });
      if (res.status === 401 || res.status === 403) {
        return { ok: false, status: "error", detail: `Custom endpoint rejected credentials (HTTP ${res.status}).` };
      }
      return res.ok
        ? { ok: true, status: "connected", detail: `Connected to custom endpoint (${cleanBase})` }
        : { ok: false, status: "error", detail: `Custom endpoint returned HTTP ${res.status}.` };
    } catch (err) {
      return { ok: false, status: "error", detail: redactSecrets(err instanceof Error ? err.message : "Probe failed.") };
    }
  }

  if (!key || key.length < 8) {
    return { ok: false, status: "error", detail: "API key is too short or missing." };
  }

  if (input.providerId === "openrouter") {
    const res = await testOpenRouterKey(key, fetchFn);
    return res.ok
      ? { ok: true, status: "connected", detail: res.label ? `Verified (${res.label})` : "OpenRouter key verified" }
      : { ok: false, status: "error", detail: res.error || "OpenRouter key verification failed." };
  }

  const probeTable: Partial<Record<Exclude<CloudProviderName, "openrouter" | "custom">, { url: string; headers: Record<string, string> }>> = {
    openai: { url: "https://api.openai.com/v1/models", headers: { Authorization: `Bearer ${key}` } },
    anthropic: {
      url: "https://api.anthropic.com/v1/models",
      headers: { "x-api-key": key, "anthropic-version": "2023-06-01" },
    },
    gemini: {
      url: `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(key)}`,
      headers: {},
    },
    groq: { url: "https://api.groq.com/openai/v1/models", headers: { Authorization: `Bearer ${key}` } },
    deepseek: { url: "https://api.deepseek.com/models", headers: { Authorization: `Bearer ${key}` } },
    xai: { url: "https://api.x.ai/v1/models", headers: { Authorization: `Bearer ${key}` } },
    mistral: { url: "https://api.mistral.ai/v1/models", headers: { Authorization: `Bearer ${key}` } },
    together: { url: "https://api.together.xyz/v1/models", headers: { Authorization: `Bearer ${key}` } },
    fireworks: {
      url: "https://api.fireworks.ai/inference/v1/models?page_size=5",
      headers: { Authorization: `Bearer ${key}` },
    },
    cohere: { url: "https://api.cohere.com/v1/models", headers: { Authorization: `Bearer ${key}` } },
  };

  if (input.providerId === "perplexity") {
    try {
      const res = await fetchFn("https://api.perplexity.ai/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
        body: JSON.stringify({
          model: "sonar",
          max_tokens: 8,
          messages: [{ role: "user", content: "ping" }],
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (res.status === 401 || res.status === 403) {
        return { ok: false, status: "error", detail: `Perplexity rejected key (HTTP ${res.status}).` };
      }
      return res.ok
        ? { ok: true, status: "connected", detail: "Perplexity Sonar key verified" }
        : { ok: false, status: "error", detail: `Perplexity returned HTTP ${res.status}.` };
    } catch (err) {
      return { ok: false, status: "error", detail: redactSecrets(err instanceof Error ? err.message : "Probe failed.") };
    }
  }

  const target = probeTable[input.providerId];
  if (!target) {
    return { ok: true, status: "configured", detail: "API key saved." };
  }

  try {
    const res = await fetchFn(target.url, {
      method: "GET",
      headers: target.headers,
      signal: AbortSignal.timeout(9000),
    });
    if (res.ok) {
      return { ok: true, status: "connected", detail: `Verified live connection to ${input.providerId}` };
    }
    const errText = redactSecrets(await res.text().catch(() => "")).slice(0, 120);
    return {
      ok: false,
      status: "error",
      detail: `${input.providerId} returned HTTP ${res.status}${errText ? `: ${errText}` : ""}`,
    };
  } catch (err) {
    return {
      ok: false,
      status: "error",
      detail: redactSecrets(err instanceof Error ? err.message : "Network check failed."),
    };
  }
}

type StoredProviderRow = {
  provider_id: string;
  encrypted_secret: string;
  masked_key: string;
  base_url: string;
  custom_model: string;
  status: string;
  account_label: string;
  last_error: string;
  updated_at: string;
};

export async function listUserProviderStatuses(
  sql: ProviderSql,
  userId: string,
  options?: { sessionOpenrouterKey?: string; ollamaReachable?: boolean; ollamaBaseUrl?: string; ollamaModel?: string },
) {
  const rows = await sql.query<StoredProviderRow>(
    `select provider_id, encrypted_secret, masked_key, base_url, custom_model, status, account_label, last_error, updated_at
     from ide_user_provider_keys where user_id = $1`,
    [userId],
  );
  const byId = new Map(rows.map((r) => [r.provider_id, r]));

  const envMap: Partial<Record<Exclude<ModelProviderId, "local">, string | undefined>> = {
    openrouter: env("OPENROUTER_API_KEY") || options?.sessionOpenrouterKey,
    groq: env("GROQ_API_KEY"),
    gemini: env("GEMINI_API_KEY"),
    openai: env("OPENAI_API_KEY"),
    anthropic: env("ANTHROPIC_API_KEY"),
    deepseek: env("DEEPSEEK_API_KEY"),
    mistral: env("MISTRAL_API_KEY"),
    together: env("TOGETHER_API_KEY"),
    fireworks: env("FIREWORKS_API_KEY"),
    perplexity: env("PERPLEXITY_API_KEY"),
    cohere: env("COHERE_API_KEY"),
    // NOTE: Deliberately do NOT auto-read server env XAI_API_KEY ("DONT USE XAI" server safeguard)
  };

  return PROVIDER_CATALOG.map((meta) => {
    const saved = byId.get(meta.id);
    const hasEnv = Boolean(envMap[meta.id]?.trim());
    if (meta.id === "ollama") {
      const reachable = Boolean(options?.ollamaReachable);
      return {
        ...meta,
        configured: reachable || Boolean(options?.ollamaModel),
        status: reachable ? ("connected" as const) : ("not_configured" as const),
        maskedKey: "",
        baseUrl: options?.ollamaBaseUrl || "http://127.0.0.1:11434",
        customModel: options?.ollamaModel || "",
        note: reachable
          ? `Ollama active (${options?.ollamaModel || "local runtime"})`
          : "Local runtime inactive or no Ollama model selected",
      };
    }

    const savedStatus = saved?.status === "connected" || saved?.status === "configured" ? saved.status : null;
    const configured = Boolean(savedStatus || hasEnv);
    return {
      ...meta,
      configured,
      status: savedStatus ?? (hasEnv ? ("configured" as const) : ("not_configured" as const)),
      maskedKey: saved?.masked_key || (hasEnv ? "env-configured" : ""),
      baseUrl: saved?.base_url || "",
      customModel: saved?.custom_model || "",
      note:
        saved?.account_label ||
        saved?.last_error ||
        (hasEnv ? "Configured via server/session environment" : "Add your API key to activate"),
    };
  });
}

export async function saveUserProviderKey(
  sql: ProviderSql,
  userId: string,
  input: {
    providerId: Exclude<ModelProviderId, "local">;
    apiKey?: string;
    baseUrl?: string;
    customModel?: string;
    verify?: boolean;
  },
) {
  let cleanBaseUrl = input.baseUrl?.trim() ?? "";
  if (input.providerId === "custom" && cleanBaseUrl) {
    cleanBaseUrl = await validateCustomProviderUrl(cleanBaseUrl);
  }

  let status: "connected" | "configured" | "error" = "configured";
  let detail = "Saved in encrypted user vault.";
  if (input.verify !== false) {
    const check = await verifyProviderCredentials({
      providerId: input.providerId,
      apiKey: input.apiKey,
      baseUrl: cleanBaseUrl,
      customModel: input.customModel,
    });
    status = check.status;
    detail = check.detail;
    if (!check.ok && input.apiKey?.trim()) {
      throw new Error(check.detail);
    }
  }

  const encrypted = encryptVaultJson({ apiKey: input.apiKey?.trim() ?? "" });
  const masked = input.apiKey?.trim() ? maskApiKey(input.apiKey.trim()) : "";

  await sql.query(
    `insert into ide_user_provider_keys (
       user_id, provider_id, encrypted_secret, masked_key, base_url, custom_model, status, account_label, last_error, last_tested_at, updated_at
     ) values ($1, $2, $3, $4, $5, $6, $7, $8, '', now(), now())
     on conflict (user_id, provider_id) do update set
       encrypted_secret = excluded.encrypted_secret,
       masked_key = excluded.masked_key,
       base_url = excluded.base_url,
       custom_model = excluded.custom_model,
       status = excluded.status,
       account_label = excluded.account_label,
       last_error = '',
       last_tested_at = now(),
       updated_at = now()`,
    [userId, input.providerId, encrypted, masked, cleanBaseUrl, input.customModel?.trim() ?? "", status, detail.slice(0, 240)],
  );

  return { ok: true, providerId: input.providerId, status, maskedKey: masked, detail };
}

export async function deleteUserProviderKey(sql: ProviderSql, userId: string, providerId: string): Promise<void> {
  await sql.query(`delete from ide_user_provider_keys where user_id = $1 and provider_id = $2`, [userId, providerId]);
}

export async function loadMergedGatewayKeys(
  sql: ProviderSql,
  userId: string | null | undefined,
  request?: Request,
  userSettings?: { preferences?: { ollamaBaseUrl?: string; ollamaDefaultModel?: string } } | null,
): Promise<GatewayKeys> {
  const vaultMap = new Map<string, { apiKey?: string; baseUrl?: string; customModel?: string }>();
  if (userId) {
    const rows = await sql
      .query<StoredProviderRow>(
        `select provider_id, encrypted_secret, base_url, custom_model from ide_user_provider_keys where user_id = $1`,
        [userId],
      )
      .catch(() => []);
    for (const row of rows) {
      const dec = decryptVaultJson<{ apiKey?: string }>(row.encrypted_secret);
      vaultMap.set(row.provider_id, {
        apiKey: dec?.apiKey?.trim(),
        baseUrl: row.base_url?.trim(),
        customModel: row.custom_model?.trim(),
      });
    }
  }

  const pick = (id: string, envName?: string) =>
    vaultMap.get(id)?.apiKey || (envName ? env(envName) : undefined);

  const sessionOrHeader = request ? extractOpenRouterByokKey(request) : undefined;
  const ollamaTag = userSettings?.preferences?.ollamaDefaultModel?.trim();
  const ollamaBase = userSettings?.preferences?.ollamaBaseUrl?.trim() || env("OLLAMA_BASE_URL") || "http://127.0.0.1:11434";

  return {
    openrouterKey: sessionOrHeader || pick("openrouter", "OPENROUTER_API_KEY"),
    groqKey: pick("groq", "GROQ_API_KEY"),
    geminiKey: pick("gemini", "GEMINI_API_KEY"),
    openaiKey: pick("openai", "OPENAI_API_KEY"),
    anthropicKey: pick("anthropic", "ANTHROPIC_API_KEY"),
    deepseekKey: pick("deepseek", "DEEPSEEK_API_KEY"),
    xaiKey: vaultMap.get("xai")?.apiKey,
    mistralKey: pick("mistral", "MISTRAL_API_KEY"),
    togetherKey: pick("together", "TOGETHER_API_KEY"),
    fireworksKey: pick("fireworks", "FIREWORKS_API_KEY"),
    perplexityKey: pick("perplexity", "PERPLEXITY_API_KEY"),
    cohereKey: pick("cohere", "COHERE_API_KEY"),
    customApiKey: vaultMap.get("custom")?.apiKey,
    customBaseUrl: vaultMap.get("custom")?.baseUrl,
    customModel: vaultMap.get("custom")?.customModel,
    ollamaBaseUrl: ollamaTag || vaultMap.get("ollama")?.baseUrl ? (vaultMap.get("ollama")?.baseUrl || ollamaBase) : undefined,
  };
}
