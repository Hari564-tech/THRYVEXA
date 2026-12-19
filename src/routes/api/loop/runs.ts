import { mkdirSync } from "node:fs";
import { createFileRoute } from "@tanstack/react-router";
import { UnauthorizedError } from "@/lib/auth/verify.server";
import { getSql } from "@/lib/db";
import {
  computeLoopQualityMetrics,
  listLoopRuns,
  recoverInterruptedRuns,
  startLoopRun,
} from "@/modules/loop-engine/controller.server";
import { LoopTypeSchema, TriggerSourceSchema, type AuthorityLevel } from "@/modules/loop-engine/types";
import { loadMergedGatewayKeys } from "@/modules/model-gateway/provider-vault.server";
import { FallbackPolicySchema, RoutingModeSchema } from "@/modules/model-gateway/types";
import { ensureOrchestrationProject } from "@/modules/orchestrator/runs.server";
import { ProjectForbiddenError, ProjectNotFoundError } from "@/modules/projects/projects.server";
import { requireApiUser } from "@/modules/security/auth-session.server";
import { resolveSafeWorkspacePath } from "@/modules/security/path-guard";
import { enforceUserAndIpRateLimit, rateLimitResponse } from "@/modules/security/rate-limit.server";
import { redactSecrets } from "@/modules/security/redact";
import { getUserSettings } from "@/modules/settings/user-settings.server";
import { resolveActiveWorkspaceRoot } from "@/modules/workspace/workspace-root.server";

const SSE_HEADERS = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-cache, no-transform",
  Connection: "keep-alive",
  "X-Accel-Buffering": "no",
};

export const Route = createFileRoute("/api/loop/runs")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const user = await requireApiUser(request);
          const url = new URL(request.url);
          const projectId = url.searchParams.get("projectId") ?? undefined;
          const recover = url.searchParams.get("recover") !== "0";
          const sql = await getSql();
          const recovery = recover ? await recoverInterruptedRuns({ userId: user.id, sqlOverride: sql }) : { recoveredRunIds: [] };
          const [runs, metrics] = await Promise.all([
            listLoopRuns(user.id, projectId, sql),
            computeLoopQualityMetrics(user.id, projectId, sql),
          ]);
          return Response.json({ ok: true, runs, metrics, recoveredRunIds: recovery.recoveredRunIds });
        } catch (err) {
          if (err instanceof UnauthorizedError) {
            return Response.json({ ok: false, error: "Authentication required." }, { status: 401 });
          }
          console.error("[loop-engine] list runs failed", err);
          return Response.json({ ok: false, error: "Unable to load Loop Engine runs." }, { status: 500 });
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
          keyPrefix: "loop_engine_run",
          limit: 15,
          windowMs: 60_000,
        });
        if (!rl.allowed) return rateLimitResponse(rl, "Loop Engine rate limit exceeded.");

        const body = (await request.json().catch(() => null)) as {
          objective?: string;
          projectId?: string;
          loopType?: string;
          triggerSource?: string;
          routingMode?: string;
          fallbackPolicy?: string;
          preferredModelId?: string;
          taskModels?: Record<string, string>;
          mcpServerIds?: string[];
          activeFilePath?: string;
          maxAuthorityLevel?: number;
          autoExecute?: boolean;
          explicitTestCommand?: string;
          stream?: boolean;
        } | null;

        const objective = body?.objective?.trim() ?? "";
        if (objective.length < 3 || objective.length > 8000) {
          return Response.json(
            { ok: false, error: "Engineering objective must be between 3 and 8000 characters." },
            { status: 400 },
          );
        }

        const sql = await getSql();
        let workspaceRoot = resolveActiveWorkspaceRoot();
        try {
          const project = await ensureOrchestrationProject(user, body?.projectId, sql);
          if (project.workspacePath && project.workspacePath !== ".") {
            try {
              const safe = resolveSafeWorkspacePath(workspaceRoot, project.workspacePath);
              mkdirSync(safe.absolutePath, { recursive: true });
              workspaceRoot = safe.absolutePath;
            } catch {
              /* fallback to active workspace root */
            }
          }
        } catch (err) {
          if (err instanceof ProjectForbiddenError) {
            return Response.json({ ok: false, error: err.message }, { status: 403 });
          }
          if (err instanceof ProjectNotFoundError) {
            return Response.json({ ok: false, error: err.message }, { status: 404 });
          }
          return Response.json({ ok: false, error: "Workspace project resolution failed." }, { status: 500 });
        }

        const userSettings = await getUserSettings(user, sql).catch(() => null);
        const keys = await loadMergedGatewayKeys(sql, user.id, request, userSettings);
        const defaultOllama = userSettings?.preferences?.ollamaDefaultModel?.trim();
        const hasCloud = Boolean(
          keys.openrouterKey ||
            keys.openaiKey ||
            keys.anthropicKey ||
            keys.groqKey ||
            keys.geminiKey ||
            keys.deepseekKey ||
            keys.mistralKey ||
            keys.xaiKey ||
            keys.togetherKey ||
            keys.fireworksKey ||
            keys.perplexityKey ||
            keys.cohereKey ||
            keys.customBaseUrl,
        );
        const preferredModelId =
          body?.preferredModelId || (!hasCloud && defaultOllama ? `ollama/${defaultOllama}` : undefined);

        const parsedLoop = body?.loopType ? LoopTypeSchema.safeParse(body.loopType) : null;
        const parsedTrigger = body?.triggerSource ? TriggerSourceSchema.safeParse(body.triggerSource) : null;
        const parsedMode = RoutingModeSchema.safeParse(body?.routingMode ?? "smart");
        const parsedFallback = body?.fallbackPolicy ? FallbackPolicySchema.safeParse(body.fallbackPolicy) : null;
        const maxAuthority =
          typeof body?.maxAuthorityLevel === "number" &&
          body.maxAuthorityLevel >= 1 &&
          body.maxAuthorityLevel <= 5
            ? (Math.round(body.maxAuthorityLevel) as AuthorityLevel)
            : undefined;

        const wantsStream = body?.stream === true || request.headers.get("accept")?.includes("text/event-stream");
        if (!wantsStream) {
          const detail = await startLoopRun({
            user,
            projectId: body?.projectId,
            objective,
            loopType: parsedLoop?.success ? parsedLoop.data : undefined,
            triggerSource: parsedTrigger?.success ? parsedTrigger.data : undefined,
            routingMode: parsedMode.success ? parsedMode.data : "smart",
            preferredModelId,
            fallbackPolicy: parsedFallback?.success ? parsedFallback.data : undefined,
            userSettings,
            taskModels: body?.taskModels,
            mcpServerIds: Array.isArray(body?.mcpServerIds) ? body.mcpServerIds : undefined,
            activeFilePath: body?.activeFilePath,
            maxAuthorityLevel: maxAuthority,
            autoExecute: body?.autoExecute !== false,
            explicitTestCommand: body?.explicitTestCommand,
            keys,
            workspaceRoot,
            sqlOverride: sql,
          });
          return Response.json({ ok: true, detail }, { status: 201 });
        }

        const encoder = new TextEncoder();
        const stream = new ReadableStream({
          async start(controller) {
            let closed = false;
            const sendEvent = (payload: unknown) => {
              if (closed) return;
              try {
                controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
              } catch {
                closed = true;
              }
            };
            try {
              const detail = await startLoopRun({
                user,
                projectId: body?.projectId,
                objective,
                loopType: parsedLoop?.success ? parsedLoop.data : undefined,
                triggerSource: parsedTrigger?.success ? parsedTrigger.data : undefined,
                routingMode: parsedMode.success ? parsedMode.data : "smart",
                preferredModelId,
                fallbackPolicy: parsedFallback?.success ? parsedFallback.data : undefined,
                userSettings,
                taskModels: body?.taskModels,
                mcpServerIds: Array.isArray(body?.mcpServerIds) ? body.mcpServerIds : undefined,
                activeFilePath: body?.activeFilePath,
                maxAuthorityLevel: maxAuthority,
                autoExecute: body?.autoExecute !== false,
                explicitTestCommand: body?.explicitTestCommand,
                keys,
                workspaceRoot,
                sqlOverride: sql,
                signal: request.signal,
                onEvent: (ev) => sendEvent({ kind: "event", event: ev }),
              });
              sendEvent({ kind: "done", detail });
            } catch (err) {
              sendEvent({
                kind: "error",
                error: redactSecrets(err instanceof Error ? err.message : "Loop Engine execution failed."),
              });
            } finally {
              if (!closed) {
                closed = true;
                try {
                  controller.close();
                } catch {
                  /* ignore */
                }
              }
            }
          },
        });
        return new Response(stream, { status: 200, headers: SSE_HEADERS });
      },
    },
  },
});
