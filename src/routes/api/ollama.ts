import { createFileRoute } from "@tanstack/react-router";
import { UnauthorizedError } from "@/lib/auth/verify.server";
import {
  DEFAULT_OLLAMA_BASE_URL,
  OllamaProvider,
  formatOllamaError,
  normalizeOllamaBaseUrl,
} from "@/modules/model-gateway/ollama.server";
import { requireApiUser } from "@/modules/security/auth-session.server";
import {
  enforceUserAndIpRateLimit,
  rateLimitResponse,
} from "@/modules/security/rate-limit.server";
import { getUserSettings } from "@/modules/settings/user-settings.server";

const SSE_HEADERS = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-cache, no-transform",
  Connection: "keep-alive",
};

async function resolveOllamaUrl(user: { id: string; email?: string | null; name?: string | null }, requestedUrl?: string | null) {
  if (requestedUrl?.trim()) return normalizeOllamaBaseUrl(requestedUrl);
  try {
    const settings = await getUserSettings(user);
    return normalizeOllamaBaseUrl(settings.preferences.ollamaBaseUrl);
  } catch {
    return DEFAULT_OLLAMA_BASE_URL;
  }
}

export const Route = createFileRoute("/api/ollama")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        let user;
        try {
          user = await requireApiUser(request);
        } catch (err) {
          if (err instanceof UnauthorizedError) {
            return Response.json({ ok: false, error: "Authentication required." }, { status: 401 });
          }
          return Response.json({ ok: false, error: "Authentication error." }, { status: 500 });
        }

        const url = new URL(request.url);
        const action = url.searchParams.get("action") ?? "tags";
        let baseUrl: string;
        try {
          baseUrl = await resolveOllamaUrl(user, url.searchParams.get("baseUrl"));
        } catch (err) {
          return Response.json(
            { ok: false, error: err instanceof Error ? err.message : "Invalid Ollama URL." },
            { status: 400 },
          );
        }

        const provider = new OllamaProvider({ baseUrl });
        if (action === "show") {
          const model = url.searchParams.get("model")?.trim() ?? "";
          if (!model) {
            return Response.json({ ok: false, error: "Model name is required." }, { status: 400 });
          }
          try {
            const detail = await provider.getModelInfo(model);
            return Response.json({ ok: true, baseUrl, detail });
          } catch (err) {
            return Response.json({ ok: false, baseUrl, error: formatOllamaError(err, model) }, { status: 502 });
          }
        }

        try {
          const models = await provider.listModels();
          return Response.json({ ok: true, baseUrl, models });
        } catch (err) {
          return Response.json({ ok: false, baseUrl, error: formatOllamaError(err) }, { status: 502 });
        }
      },

      POST: async ({ request }) => {
        let user;
        try {
          user = await requireApiUser(request);
        } catch (err) {
          if (err instanceof UnauthorizedError) {
            return Response.json({ ok: false, error: "Authentication required." }, { status: 401 });
          }
          return Response.json({ ok: false, error: "Authentication error." }, { status: 500 });
        }

        const rl = await enforceUserAndIpRateLimit(request, user.id, {
          keyPrefix: "ollama_api",
          limit: 30,
          windowMs: 60_000,
        });
        if (!rl.allowed) return rateLimitResponse(rl, "Ollama endpoint rate limit exceeded.");

        const body = (await request.json().catch(() => null)) as {
          action?: "test" | "pull" | "chat_test" | "embed";
          baseUrl?: string;
          model?: string;
          prompt?: string;
          texts?: string[];
          stream?: boolean;
        } | null;

        if (!body?.action) {
          return Response.json({ ok: false, error: "Action is required." }, { status: 400 });
        }

        let baseUrl: string;
        try {
          baseUrl = await resolveOllamaUrl(user, body.baseUrl);
        } catch (err) {
          return Response.json(
            { ok: false, error: err instanceof Error ? err.message : "Invalid Ollama URL." },
            { status: 400 },
          );
        }

        const provider = new OllamaProvider({ baseUrl });

        if (body.action === "test") {
          const status = await provider.testConnection();
          if (!status.ok) return Response.json(status, { status: 502 });
          const models = await provider.listModels().catch(() => []);
          return Response.json({ ...status, models });
        }

        if (body.action === "embed") {
          const texts = Array.isArray(body.texts) ? body.texts.slice(0, 16) : [];
          try {
            const embeddings = await provider.embed(texts, body.model || "nomic-embed-text");
            return Response.json({ ok: true, count: embeddings.length, dims: embeddings[0]?.length ?? 0 });
          } catch (err) {
            return Response.json({ ok: false, error: formatOllamaError(err, body.model) }, { status: 502 });
          }
        }

        if (body.action === "chat_test") {
          const model = body.model?.trim() ?? "";
          if (!model) {
            return Response.json({ ok: false, error: "Model name is required." }, { status: 400 });
          }
          const result = await provider.chat(
            [{ role: "user", content: body.prompt?.trim() || "Reply with OK." }],
            { model, stream: false, options: { num_predict: 64, temperature: 0.1 } },
          );
          return Response.json(result, { status: result.ok ? 200 : 502 });
        }

        if (body.action === "pull") {
          const model = body.model?.trim() ?? "";
          if (!model) {
            return Response.json({ ok: false, error: "Model name is required to pull." }, { status: 400 });
          }

          if (body.stream === false) {
            try {
              const events: unknown[] = [];
              await provider.pullModel(model, (ev) => events.push(ev), request.signal);
              return Response.json({ ok: true, model, eventsCount: events.length });
            } catch (err) {
              return Response.json({ ok: false, error: formatOllamaError(err, model) }, { status: 502 });
            }
          }

          const encoder = new TextEncoder();
          const stream = new ReadableStream({
            async start(controller) {
              const send = (obj: unknown) => {
                controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`));
              };
              try {
                await provider.pullModel(model, (ev) => send({ type: "progress", ...ev }), request.signal);
                send({ type: "done", ok: true, model });
              } catch (err) {
                send({ type: "error", ok: false, error: formatOllamaError(err, model) });
              } finally {
                controller.close();
              }
            },
          });
          return new Response(stream, { headers: SSE_HEADERS });
        }

        return Response.json({ ok: false, error: "Unsupported action." }, { status: 400 });
      },
    },
  },
});
