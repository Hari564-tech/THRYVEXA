import { createFileRoute } from "@tanstack/react-router";
import { getFirebaseWebConfig } from "@/lib/auth/firebase.server";
import { dbSource, getSql } from "@/lib/db";
import { configuredProvidersFromKeys } from "@/modules/model-gateway/executor.server";
import { DEFAULT_MODEL_CATALOG } from "@/modules/model-gateway/registry";
import type { ModelProviderId } from "@/modules/model-gateway/types";
import { getConfiguredAuthProviders } from "@/modules/system/status.server";

const HEALTH_PROVIDER_META: ReadonlyArray<{
  id: ModelProviderId;
  label: string;
  defaultModel: string;
}> = [
  { id: "openrouter", label: "OpenRouter (300+ Models)", defaultModel: "openrouter/auto" },
  { id: "openai", label: "OpenAI Direct", defaultModel: "gpt-4.1" },
  { id: "anthropic", label: "Anthropic Claude Direct", defaultModel: "claude-sonnet-4-20250514" },
  { id: "gemini", label: "Google Gemini", defaultModel: "gemini-2.5-flash" },
  { id: "groq", label: "Groq (LPU)", defaultModel: "openai/gpt-oss-120b" },
  { id: "deepseek", label: "DeepSeek", defaultModel: "deepseek-chat" },
  { id: "xai", label: "xAI Grok (BYOK)", defaultModel: "grok-3" },
  { id: "mistral", label: "Mistral AI", defaultModel: "mistral-large-latest" },
  { id: "together", label: "Together AI", defaultModel: "meta-llama/Llama-3.3-70B-Instruct-Turbo" },
  { id: "fireworks", label: "Fireworks AI", defaultModel: "accounts/fireworks/models/deepseek-v3p1" },
  { id: "perplexity", label: "Perplexity Sonar", defaultModel: "sonar-pro" },
  { id: "cohere", label: "Cohere", defaultModel: "command-a-03-2025" },
  { id: "custom", label: "Custom OpenAI-Compatible", defaultModel: "custom" },
  { id: "ollama", label: "Ollama (Local)", defaultModel: "llama3.2" },
];

async function readTotalModelTokens(): Promise<number> {
  try {
    const sql = await getSql();
    const rows = await sql.query<{ tokens: number }>(
      "select coalesce(sum(prompt_tokens + completion_tokens), 0) as tokens from ide_model_usage",
    );
    return Number(rows[0]?.tokens) || 0;
  } catch {
    return 0;
  }
}

export const Route = createFileRoute("/api/health")({
  server: {
    handlers: {
      GET: async () => {
        const configured = configuredProvidersFromKeys({
          openrouterKey: process.env.OPENROUTER_API_KEY,
          groqKey: process.env.GROQ_API_KEY,
          geminiKey: process.env.GEMINI_API_KEY,
          openaiKey: process.env.OPENAI_API_KEY,
          anthropicKey: process.env.ANTHROPIC_API_KEY,
          deepseekKey: process.env.DEEPSEEK_API_KEY,
          xaiKey: process.env.XAI_API_KEY,
          mistralKey: process.env.MISTRAL_API_KEY,
          togetherKey: process.env.TOGETHER_API_KEY,
          fireworksKey: process.env.FIREWORKS_API_KEY,
          perplexityKey: process.env.PERPLEXITY_API_KEY,
          cohereKey: process.env.COHERE_API_KEY,
          ollamaBaseUrl: process.env.OLLAMA_BASE_URL,
        });

        const activeCloudProvider =
          HEALTH_PROVIDER_META.find((p) => p.id !== "ollama" && configured.has(p.id)) ?? null;
        const activeProvider =
          activeCloudProvider ?? (configured.has("ollama") ? HEALTH_PROVIDER_META[HEALTH_PROVIDER_META.length - 1] : null);

        const catalogMatch = activeProvider
          ? DEFAULT_MODEL_CATALOG.find((m) => m.provider === activeProvider.id)
          : undefined;
        const activeModel = activeProvider ? (catalogMatch?.id ?? activeProvider.defaultModel) : null;

        const providers = HEALTH_PROVIDER_META.map((entry) => {
          const isConfigured = configured.has(entry.id);
          const isActive = activeProvider?.id === entry.id;
          return {
            id: entry.id,
            label: entry.label,
            configured: isConfigured,
            active: isActive,
            status: isConfigured ? "configured" : "not_configured",
            required: false,
            note: isConfigured
              ? `${entry.label} configured via server environment.`
              : `Configure ${entry.label} in Model Providers.`,
          };
        });

        const [tokens, fbConfig] = await Promise.all([
          readTotalModelTokens(),
          getFirebaseWebConfig().catch(() => ({ configured: false, source: "none" as const, config: null })),
        ]);
        const authProviders = getConfiguredAuthProviders();

        return Response.json({
          ok: true,
          app: "THRYVEXA",
          ai: Boolean(activeProvider),
          provider: activeProvider?.id ?? "none",
          model: activeModel,
          cloud: activeCloudProvider ? "ready" : configured.has("ollama") ? "ollama" : "unconfigured",
          providers,
          database: dbSource,
          tokens,
          authProviders,
          firebaseAuth: {
            configured: fbConfig.configured,
            source: fbConfig.source,
            projectId: fbConfig.config?.projectId ?? null,
          },
        });
      },
    },
  },
});
