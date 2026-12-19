import { mkdirSync } from "node:fs";
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { UnauthorizedError } from "@/lib/auth/verify.server";
import { getSql } from "@/lib/db";
import {
  runWorkspaceAgentTurn,
  type WorkspaceChatMode,
} from "@/modules/agent-runtime/workspace-agent.server";
import {
  CustomAgentForbiddenError,
  CustomAgentNotFoundError,
  getCustomAgentForUser,
} from "@/modules/agents/custom-agents.server";
import { loadMergedGatewayKeys } from "@/modules/model-gateway/provider-vault.server";
import { FallbackPolicySchema } from "@/modules/model-gateway/types";
import {
  ensureOrchestrationProject,
  recordAgentModelUsage,
} from "@/modules/orchestrator/runs.server";
import { ProjectForbiddenError, ProjectNotFoundError } from "@/modules/projects/projects.server";
import {
  ensureIdeUserProfile,
  requireApiUser,
} from "@/modules/security/auth-session.server";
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

const RunCustomAgentInputSchema = z.object({
  agentId: z.string().trim().min(1, "agentId is required."),
  prompt: z.string().trim().max(12000).optional(),
  messages: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string().max(12000),
      }),
    )
    .max(20)
    .optional(),
  projectId: z.string().trim().optional(),
  chatMode: z.enum(["ask", "plan", "build", "debug", "review", "agent"]).optional(),
  approvalId: z.string().trim().optional(),
  fallbackPolicy: FallbackPolicySchema.optional(),
  stream: z.boolean().optional(),
});

export const Route = createFileRoute("/api/agents/custom/run")({
  server: {
    handlers: {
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
          keyPrefix: "custom_agent_run",
          limit: 20,
          windowMs: 60_000,
        });
        if (!rl.allowed) {
          return rateLimitResponse(rl, "Custom agent rate limit exceeded.");
        }

        const rawBody = await request.json().catch(() => null);
        const parsed = RunCustomAgentInputSchema.safeParse(rawBody);
        if (!parsed.success) {
          return Response.json(
            { ok: false, error: parsed.error.issues[0]?.message || "Invalid custom agent run payload." },
            { status: 400 },
          );
        }

        const body = parsed.data;
        const promptText = body.prompt?.trim() || "";
        const messages =
          body.messages && body.messages.length > 0
            ? body.messages
            : promptText
              ? [{ role: "user" as const, content: promptText }]
              : [];

        if (messages.length === 0) {
          return Response.json(
            { ok: false, error: "Either prompt or messages is required." },
            { status: 400 },
          );
        }

        const sql = await getSql();
        await ensureIdeUserProfile(sql, user);

        let agent;
        try {
          agent = await getCustomAgentForUser(user.id, body.agentId, sql);
        } catch (err) {
          if (err instanceof CustomAgentNotFoundError) {
            return Response.json({ ok: false, error: err.message }, { status: 404 });
          }
          if (err instanceof CustomAgentForbiddenError) {
            return Response.json({ ok: false, error: err.message }, { status: 403 });
          }
          return Response.json(
            { ok: false, error: redactSecrets(err instanceof Error ? err.message : "Failed to load custom agent.") },
            { status: 500 },
          );
        }

        if (!agent.enabled) {
          return Response.json(
            { ok: false, error: `Custom agent "${agent.name}" is currently disabled.` },
            { status: 400 },
          );
        }

        let workspaceRoot = resolveActiveWorkspaceRoot();
        let projectId: string | undefined;
        try {
          const project = await ensureOrchestrationProject(user, body.projectId, sql);
          projectId = project.id;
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
          return Response.json({ ok: false, error: "Project resolution failed." }, { status: 500 });
        }

        const userSettings = await getUserSettings(user, sql).catch(() => null);
        const keys = await loadMergedGatewayKeys(sql, user.id, request, userSettings);
        const chatMode: WorkspaceChatMode =
          body.chatMode ?? (agent.capabilityPermissions.write ? "agent" : "ask");
        const userQuestion =
          [...messages].reverse().find((m) => m.role === "user")?.content ?? promptText;

        const wantsStream =
          body.stream === true ||
          (body.stream !== false &&
            (request.headers.get("accept")?.includes("text/event-stream") ?? true));

        if (!wantsStream) {
          const startedAt = Date.now();
          const result = await runWorkspaceAgentTurn({
            workspaceRoot,
            userId: user.id,
            projectId,
            sqlOverride: sql,
            chatMode,
            customAgent: agent,
            agentsRules: agent.agentsRules,
            skillSlugs: agent.skillSlugs,
            mcpServerIds: agent.mcpServerIds,
            capabilityPermissions: agent.capabilityPermissions,
            toolPermissions: agent.toolPermissions,
            routingMode: agent.routingMode,
            preferredModelId: agent.modelId ?? undefined,
            fallbackPolicy: body.fallbackPolicy,
            userSettings,
            temperature: agent.temperature,
            maxTokens: agent.maxTokens,
            approvalId: body.approvalId ?? null,
            keys,
            messages,
            userPrompt: userQuestion,
            signal: request.signal,
          });

          if (result.ok) {
            await recordAgentModelUsage(
              {
                userId: user.id,
                projectId: projectId ?? null,
                runId: null,
                provider: result.provider,
                modelId: result.model,
                promptTokens: result.promptTokens,
                completionTokens: result.completionTokens,
                estimatedCostUsd: result.estimatedCostUsd,
                latencyMs: Date.now() - startedAt,
              },
              sql,
            ).catch(() => {});
          }

          return Response.json(
            {
              ok: result.ok,
              agentId: agent.id,
              agentSlug: agent.slug,
              version: agent.activeVersion,
              text: result.text,
              reasoning: result.reasoning,
              provider: result.provider,
              model: result.model,
              fallbackFrom: result.fallbackFrom,
              changedFiles: result.changedFiles,
              pendingApprovals: result.pendingApprovals,
              usage: {
                promptTokens: result.promptTokens,
                completionTokens: result.completionTokens,
                totalTokens: result.promptTokens + result.completionTokens,
                source: result.usageSource,
              },
              ...(result.error ? { error: result.error } : {}),
            },
            { status: result.ok ? 200 : 502 },
          );
        }

        const encoder = new TextEncoder();
        const stream = new ReadableStream({
          async start(controller) {
            const startedAt = Date.now();
            let closed = false;
            const send = (payload: unknown) => {
              if (closed) return;
              try {
                controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
              } catch {
                closed = true;
              }
            };
            const heartbeat = setInterval(() => {
              if (!closed) {
                try {
                  controller.enqueue(encoder.encode(": ping\n\n"));
                } catch {
                  closed = true;
                }
              }
            }, 1500);

            try {
              send({
                type: "step",
                toolName: "agent.init",
                summary: `Starting ${agent.name} v${agent.activeVersion} (${agent.skillSlugs.length} skill(s), ${agent.mcpServerIds.length} MCP server(s))`,
              });

              const result = await runWorkspaceAgentTurn({
                workspaceRoot,
                userId: user.id,
                projectId,
                sqlOverride: sql,
                chatMode,
                customAgent: agent,
                agentsRules: agent.agentsRules,
                skillSlugs: agent.skillSlugs,
                mcpServerIds: agent.mcpServerIds,
                capabilityPermissions: agent.capabilityPermissions,
                toolPermissions: agent.toolPermissions,
                routingMode: agent.routingMode,
                preferredModelId: agent.modelId ?? undefined,
                fallbackPolicy: body.fallbackPolicy,
                userSettings,
                temperature: agent.temperature,
                maxTokens: agent.maxTokens,
                approvalId: body.approvalId ?? null,
                keys,
                messages,
                userPrompt: userQuestion,
                signal: request.signal,
                onMeta: (meta) => send({ type: "meta", ...meta }),
                onStatus: (summary) => send({ type: "step", toolName: "status", summary }),
                onStep: (step) =>
                  send({
                    type: "step",
                    toolName: step.tool,
                    status: step.status,
                    path: step.path,
                    summary: step.summary,
                    approvalId: step.approvalId,
                  }),
                onReasoning: (reasoning) => send({ type: "reasoning", reasoning }),
                onDelta: (text) => send({ type: "delta", text }),
                onApprovalRequired: (approval) =>
                  send({
                    type: "approval_required",
                    approval,
                    toolName: approval.actionType,
                    summary: `Approval required (${approval.id}): ${approval.actionType} on ${approval.target}`,
                  }),
              });

              if (!result.ok) {
                send({
                  type: "error",
                  error: redactSecrets(result.error || "Custom agent execution failed."),
                });
                return;
              }

              if (result.changedFiles.length > 0) {
                send({ type: "workspace_changed", changedFiles: result.changedFiles });
              }

              send({
                type: "usage",
                promptTokens: result.promptTokens,
                completionTokens: result.completionTokens,
                totalTokens: result.promptTokens + result.completionTokens,
                source: result.usageSource,
                provider: result.provider,
                model: result.model,
                ...(result.fallbackFrom ? { fallbackFrom: result.fallbackFrom } : {}),
              });

              await recordAgentModelUsage(
                {
                  userId: user.id,
                  projectId: projectId ?? null,
                  runId: null,
                  provider: result.provider,
                  modelId: result.model,
                  promptTokens: result.promptTokens,
                  completionTokens: result.completionTokens,
                  estimatedCostUsd: result.estimatedCostUsd,
                  latencyMs: Date.now() - startedAt,
                },
                sql,
              ).catch(() => {});

              send({ type: "done" });
            } catch (err) {
              send({
                type: "error",
                error: redactSecrets(err instanceof Error ? err.message : "Custom agent stream failed."),
              });
            } finally {
              closed = true;
              clearInterval(heartbeat);
              try {
                controller.close();
              } catch {
                /* ignore */
              }
            }
          },
        });

        return new Response(stream, { headers: SSE_HEADERS });
      },
    },
  },
});
