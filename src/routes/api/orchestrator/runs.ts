import { mkdirSync } from "node:fs";
import { createFileRoute } from "@tanstack/react-router";
import { UnauthorizedError } from "@/lib/auth/verify.server";
import { env } from "@/lib/env.server";
import { extractOpenRouterByokKey } from "@/modules/model-gateway/executor.server";
import { RoutingModeSchema } from "@/modules/model-gateway/types";
import { startAutonomousOrchestration } from "@/modules/orchestrator/engine.server";
import { ensureOrchestrationProject, listRunsForUser } from "@/modules/orchestrator/runs.server";
import { ProjectForbiddenError, ProjectNotFoundError } from "@/modules/projects/projects.server";
import { requireApiUser } from "@/modules/security/auth-session.server";
import { resolveSafeWorkspacePath } from "@/modules/security/path-guard";
import {
  enforceUserAndIpRateLimit,
  rateLimitResponse,
} from "@/modules/security/rate-limit.server";
import { redactSecrets } from "@/modules/security/redact";
import { getUserSettings } from "@/modules/settings/user-settings.server";
import { resolveActiveWorkspaceRoot } from "@/modules/workspace/workspace-root.server";

const SSE_HEADERS = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-cache, no-transform",
  Connection: "keep-alive",
  "X-Accel-Buffering": "no",
};

export const Route = createFileRoute("/api/orchestrator/runs")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const user = await requireApiUser(request);
          const url = new URL(request.url);
          const projectId = url.searchParams.get("projectId") ?? undefined;
          const runs = await listRunsForUser(user.id, projectId);
          return Response.json({ ok: true, runs });
        } catch (err) {
          if (err instanceof UnauthorizedError) {
            return Response.json({ ok: false, error: "Authentication required." }, { status: 401 });
          }
          console.error("[orchestrator] list runs failed", err);
          return Response.json({ ok: false, error: "Unable to load runs." }, { status: 500 });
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

        const body = (await request.json().catch(() => null)) as {
          instruction?: string;
          projectId?: string;
          routingMode?: string;
          preferredModelId?: string;
          activeFilePath?: string;
          stream?: boolean;
          autoExecute?: boolean;
        } | null;

        const rl = await enforceUserAndIpRateLimit(request, user.id, {
          keyPrefix: "orchestrator_run",
          limit: 15,
          windowMs: 60_000,
        });
        if (!rl.allowed) return rateLimitResponse(rl, "Orchestrator rate limit exceeded.");

        const instruction = body?.instruction?.trim() ?? "";
        if (instruction.length < 3 || instruction.length > 8000) {
          return Response.json(
            { ok: false, error: "Instruction must be between 3 and 8000 characters." },
            { status: 400 },
          );
        }

        let project;
        try {
          project = await ensureOrchestrationProject(user, body?.projectId);
        } catch (err) {
          if (err instanceof ProjectForbiddenError) {
            return Response.json({ ok: false, error: err.message }, { status: 403 });
          }
          if (err instanceof ProjectNotFoundError) {
            return Response.json({ ok: false, error: err.message }, { status: 404 });
          }
          return Response.json({ ok: false, error: "Project workspace resolution failed." }, { status: 500 });
        }

        const parsedMode = RoutingModeSchema.safeParse(body?.routingMode ?? "smart");
        const routingMode = parsedMode.success ? parsedMode.data : "smart";
        const userSettings = await getUserSettings(user).catch(() => null);
        const roleModels = userSettings?.preferences?.roleModels;
        const keys = {
          openrouterKey: extractOpenRouterByokKey(request) ?? env("OPENROUTER_API_KEY"),
          groqKey: env("GROQ_API_KEY"),
          geminiKey: env("GEMINI_API_KEY"),
          ollamaBaseUrl: userSettings?.preferences?.ollamaBaseUrl || env("OLLAMA_BASE_URL"),
        };
        const baseRoot = resolveActiveWorkspaceRoot();
        let projectWorkspaceRoot = baseRoot;
        if (project.workspacePath && project.workspacePath !== ".") {
          try {
            const safe = resolveSafeWorkspacePath(baseRoot, project.workspacePath);
            mkdirSync(safe.absolutePath, { recursive: true });
            projectWorkspaceRoot = safe.absolutePath;
          } catch {
            projectWorkspaceRoot = baseRoot;
          }
        }

        const wantsStream =
          body?.stream === true || request.headers.get("accept")?.includes("text/event-stream");

        if (!wantsStream) {
          const snapshot = await startAutonomousOrchestration({
            user,
            projectId: project.id,
            instruction,
            routingMode,
            preferredModelId: body?.preferredModelId,
            roleModels,
            workspaceRoot: projectWorkspaceRoot,
            activeFilePath: body?.activeFilePath,
            keys,
            autoExecute: body?.autoExecute !== false,
          });
          return Response.json({ ok: true, snapshot }, { status: 201 });
        }

        const encoder = new TextEncoder();
        const stream = new ReadableStream({
          async start(controller) {
            let closed = false;
            const emitLine = (payload: unknown) => {
              if (closed) return;
              controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
            };
            const heartbeat = setInterval(() => {
              if (!closed) controller.enqueue(encoder.encode(": ping\n\n"));
            }, 1500);

            try {
              await startAutonomousOrchestration({
                user,
                projectId: project.id,
                instruction,
                routingMode,
                preferredModelId: body?.preferredModelId,
                roleModels,
                workspaceRoot: projectWorkspaceRoot,
                activeFilePath: body?.activeFilePath,
                keys,
                signal: request.signal,
                autoExecute: body?.autoExecute !== false,
                onEvent: (ev) => emitLine(ev),
              });
              emitLine({ type: "stream.done" });
            } catch (err) {
              emitLine({
                type: "run.failed",
                detail: redactSecrets(err instanceof Error ? err.message : "Orchestration stream failed."),
              });
            } finally {
              closed = true;
              clearInterval(heartbeat);
              controller.close();
            }
          },
        });

        return new Response(stream, { headers: SSE_HEADERS });
      },
    },
  },
});
