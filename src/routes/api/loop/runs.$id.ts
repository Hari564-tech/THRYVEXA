import { createFileRoute } from "@tanstack/react-router";
import { UnauthorizedError } from "@/lib/auth/verify.server";
import { getSql } from "@/lib/db";
import {
  controlLoopRun,
  decideLoopApproval,
  getLoopRunDetail,
} from "@/modules/loop-engine/controller.server";
import { loadMergedGatewayKeys } from "@/modules/model-gateway/provider-vault.server";
import { updateTaskState } from "@/modules/orchestrator/runs.server";
import { ProjectForbiddenError, ProjectNotFoundError } from "@/modules/projects/projects.server";
import { listApprovalRequests } from "@/modules/security/approvals.server";
import { requireApiUser } from "@/modules/security/auth-session.server";
import { redactSecrets } from "@/modules/security/redact";
import { getUserSettings } from "@/modules/settings/user-settings.server";
import { resolveActiveWorkspaceRoot } from "@/modules/workspace/workspace-root.server";

function replyErr(err: unknown) {
  if (err instanceof UnauthorizedError) {
    return Response.json({ ok: false, error: "Authentication required." }, { status: 401 });
  }
  if (err instanceof ProjectForbiddenError) {
    return Response.json({ ok: false, error: err.message }, { status: 403 });
  }
  if (err instanceof ProjectNotFoundError) {
    return Response.json({ ok: false, error: err.message }, { status: 404 });
  }
  return Response.json(
    { ok: false, error: redactSecrets(err instanceof Error ? err.message : "Loop operation failed.") },
    { status: 500 },
  );
}

export const Route = createFileRoute("/api/loop/runs/$id")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const user = await requireApiUser(request);
          const sql = await getSql();
          const detail = await getLoopRunDetail(user.id, params.id, sql);
          const approvals =
            detail.unifiedApprovals ??
            (await listApprovalRequests(user.id, { runId: params.id }, sql).catch(() => []));
          return Response.json({ ok: true, detail, approvals });
        } catch (err) {
          return replyErr(err);
        }
      },

      POST: async ({ request, params }) => {
        let user;
        try {
          user = await requireApiUser(request);
        } catch (err) {
          return replyErr(err);
        }

        const body = (await request.json().catch(() => null)) as {
          action?: "pause" | "cancel" | "resume" | "retry_task" | "approve" | "deny" | "set_task_model";
          approvalId?: string;
          taskId?: string;
          modelId?: string | null;
          preferredModelId?: string;
        } | null;

        if (!body?.action) {
          return Response.json({ ok: false, error: "Action is required." }, { status: 400 });
        }

        try {
          const sql = await getSql();
          const userSettings = await getUserSettings(user, sql).catch(() => null);
          const keys = await loadMergedGatewayKeys(sql, user.id, request, userSettings);
          const workspaceRoot = resolveActiveWorkspaceRoot();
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
            body.preferredModelId || (!hasCloud && defaultOllama ? `ollama/${defaultOllama}` : undefined);

          if (body.action === "set_task_model") {
            if (!body.taskId) {
              return Response.json({ ok: false, error: "taskId is required." }, { status: 400 });
            }
            const current = await getLoopRunDetail(user.id, params.id, sql);
            const target = current.tasks.find((t) => t.id === body.taskId);
            if (!target) {
              return Response.json({ ok: false, error: "Task not found in run." }, { status: 404 });
            }
            await updateTaskState(
              target.id,
              { modelId: body.modelId ? body.modelId.trim() : null },
              sql,
            );
            const detail = await getLoopRunDetail(user.id, params.id, sql);
            return Response.json({ ok: true, detail });
          }

          if (body.action === "approve" || body.action === "deny") {
            if (!body.approvalId) {
              return Response.json({ ok: false, error: "approvalId is required." }, { status: 400 });
            }
            const detail = await decideLoopApproval({
              userId: user.id,
              runId: params.id,
              approvalId: body.approvalId,
              approve: body.action === "approve",
              workspaceRoot,
              keys,
              preferredModelId,
              sqlOverride: sql,
            });
            return Response.json({ ok: true, detail });
          }

          if (
            body.action === "pause" ||
            body.action === "cancel" ||
            body.action === "resume" ||
            body.action === "retry_task"
          ) {
            const detail = await controlLoopRun({
              userId: user.id,
              runId: params.id,
              action: body.action,
              taskId: body.taskId,
              workspaceRoot,
              keys,
              preferredModelId,
              sqlOverride: sql,
            });
            return Response.json({ ok: true, detail });
          }

          return Response.json({ ok: false, error: "Unsupported Loop Engine action." }, { status: 400 });
        } catch (err) {
          return replyErr(err);
        }
      },
    },
  },
});
