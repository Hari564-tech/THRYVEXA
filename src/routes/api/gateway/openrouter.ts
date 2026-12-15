import { createFileRoute } from "@tanstack/react-router";
import { env } from "@/lib/env.server";
import {
  configuredProvidersFromKeys,
  extractOpenRouterByokKey,
  resolveExecutionModel,
} from "@/modules/model-gateway/executor.server";
import {
  listOpenRouterModels,
  testOpenRouterKey,
} from "@/modules/model-gateway/openrouter.server";
import { DEFAULT_MODEL_CATALOG, selectModelRoute } from "@/modules/model-gateway/registry";
import { FallbackPolicySchema, RoutingModeSchema } from "@/modules/model-gateway/types";
import { redactSecrets } from "@/modules/security/redact";

export const Route = createFileRoute("/api/gateway/openrouter")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const url = new URL(request.url);
        const limit = Number(url.searchParams.get("limit") ?? "120");
        const apiKey = extractOpenRouterByokKey(request) ?? env("OPENROUTER_API_KEY");
        const result = await listOpenRouterModels({
          apiKey,
          limit: Number.isFinite(limit) ? limit : 120,
        });
        return Response.json({
          ok: true,
          ...result,
          byokHeaderPresent: Boolean(extractOpenRouterByokKey(request)),
          serverFallbackConfigured: Boolean(env("OPENROUTER_API_KEY")),
        });
      },

      POST: async ({ request }) => {
        const body = (await request.json().catch(() => null)) as {
          action?: string;
          apiKey?: string;
          mode?: string;
          fallbackPolicy?: string;
          preferredModelId?: string;
          taskComplexity?: "low" | "medium" | "high";
          requireTools?: boolean;
          requireReasoning?: boolean;
        } | null;

        if (!body || typeof body !== "object") {
          return Response.json({ ok: false, error: "Invalid JSON body." }, { status: 400 });
        }

        const headerKey = extractOpenRouterByokKey(request);
        const candidateKey =
          typeof body.apiKey === "string" && body.apiKey.trim()
            ? body.apiKey.trim()
            : (headerKey ?? env("OPENROUTER_API_KEY") ?? "");

        if (body.action === "test_key") {
          if (!candidateKey) {
            return Response.json(
              { ok: false, error: "Provide an OpenRouter API key (stored in browser session only)." },
              { status: 400 },
            );
          }
          const verified = await testOpenRouterKey(candidateKey);
          return Response.json(verified, { status: 200 });
        }

        if (body.action === "preview_route") {
          const parsedMode = RoutingModeSchema.safeParse(body.mode ?? "smart");
          const mode = parsedMode.success ? parsedMode.data : "smart";
          const parsedPolicy = FallbackPolicySchema.safeParse(body.fallbackPolicy ?? "auto");
          const fallbackPolicy = parsedPolicy.success ? parsedPolicy.data : "auto";
          const execution = resolveExecutionModel({
            preferredModelId: body.preferredModelId,
            mode,
            fallbackPolicy,
          });
          const configured = configuredProvidersFromKeys({
            openrouterKey: candidateKey || undefined,
            groqKey: env("GROQ_API_KEY"),
            geminiKey: env("GEMINI_API_KEY"),
          });
          const selection = selectModelRoute({
            mode,
            preferredModelId: execution.modelId,
            taskComplexity: body.taskComplexity ?? "medium",
            configuredProviders: configured,
            requirements: {
              requireTools: Boolean(body.requireTools),
              requireReasoning: Boolean(body.requireReasoning),
            },
            catalog: DEFAULT_MODEL_CATALOG,
          });
          return Response.json({ ok: true, mode, fallbackPolicy, selection });
        }

        return Response.json(
          { ok: false, error: redactSecrets(`Unsupported gateway action: ${String(body.action ?? "")}`) },
          { status: 400 },
        );
      },
    },
  },
});
