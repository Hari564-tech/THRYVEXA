import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/health")({
  server: {
    handlers: {
      GET: async () => {
        const { llmStatus } = await import("@/lib/llm.server");
        const { dbSource } = await import("@/lib/db");
        const { usageTokens } = await import("@/lib/workspace.server");
        const llm = llmStatus();
        const tokens = await usageTokens();
        return Response.json({
          ok: true,
          ai: llm.ai,
          provider: llm.provider,
          model: llm.model,
          cloud: llm.cloud,
          providers: llm.providers,
          database: dbSource,
          tokens,
        });
      },
    },
  },
});
