import { mkdirSync } from "node:fs";
import { createFileRoute } from "@tanstack/react-router";
import { UnauthorizedError } from "@/lib/auth/verify.server";
import { getSql } from "@/lib/db";
import { loadMergedGatewayKeys } from "@/modules/model-gateway/provider-vault.server";
import { FallbackPolicySchema } from "@/modules/model-gateway/types";
import { continueAutonomousExecution } from "@/modules/orchestrator/engine.server";
import {
  appendExecutionEvent,
  getRunSnapshotForUser,
  updateRunState,
  updateTaskState,
} from "@/modules/orchestrator/runs.server";
import {
  ProjectForbiddenError,
  ProjectNotFoundError,
  getProjectForUser,
} from "@/modules/projects/projects.server";
import {
  decideApprovalRequest,
  listApprovalRequests,
} from "@/modules/security/approvals.server";
import { requireApiUser } from "@/modules/security/auth-session.server";
import { resolveSafeWorkspacePath } from "@/modules/security/path-guard";
import { redactSecrets } from "@/modules/security/redact";
import { getUserSettings } from "@/modules/settings/user-settings.server";
import { resolveActiveWorkspaceRoot } from "@/modules/workspace/workspace-root.server";

function errReply(err: unknown) {
  if (err instanceof UnauthorizedError) {
    return Response.json({ ok: false, error: "Authentication required." }, { status: 401 });
  }
  if (err instanceof ProjectForbiddenError) {
    return Response.json({ ok: false, error: err.message }, { status: 403 });
  }
  if (err instanceof ProjectNotFoundError) {
    return Response.json({ ok: false, error: err.message }, { status: 404 });
  }
  const msg = redactSecrets(err instanceof Error ? err.message : "Run operation failed.");
  return Response.json({ ok: false, error: msg }, { status: 500 });
}

export const Route = createFileRoute("/api/orchestrator/runs/$id")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const user = await requireApiUser(request);
          const sql = await getSql();
          const snapshot = await getRunSnapshotForUser(user.id, params.id, sql);
          const approvals = await listApprovalRequests(user.id, { runId: params.id }, sql).catch(
            () => [],
          );
          return Response.json({ ok: true, snapshot, approvals });
        } catch (err) {
          return errReply(err);
        }
      },

      POST: async ({ request, params }) => {
        let user;
        try {
          user = await requireApiUser(request);
        } catch (err) {
          return errReply(err);
        }

        const body = (await request.json().catch(() => null)) as {
          action?: "execute" | "approve_task" | "reject_task" | "cancel" | "set_task_model";
          taskId?: string;
          modelId?: string | null;
          taskModels?: Record<string, string>;
          approvalId?: string;
          preferredModelId?: string;
          fallbackPolicy?: string;
        } | null;

        if (!body?.action) {
          return Response.json({ ok: false, error: "Action is required." }, { status: 400 });
        }

        try {
          const sql = await getSql();
          const current = await getRunSnapshotForUser(user.id, params.id, sql);
          const userSettings = await getUserSettings(user, sql).catch(() => null);
          const roleModels = userSettings?.preferences?.roleModels;
          const keys = await loadMergedGatewayKeys(sql, user.id, request, userSettings);
          const parsedFallback = body.fallbackPolicy
            ? FallbackPolicySchema.safeParse(body.fallbackPolicy)
            : null;
          const fallbackPolicy = parsedFallback?.success ? parsedFallback.data : undefined;

          const baseRoot = resolveActiveWorkspaceRoot();
          let projectWorkspaceRoot = baseRoot;
          const project = await getProjectForUser(user.id, current.run.projectId, sql).catch(() => null);
          if (project?.workspacePath && project.workspacePath !== ".") {
            try {
              const safe = resolveSafeWorkspacePath(baseRoot, project.workspacePath);
              mkdirSync(safe.absolutePath, { recursive: true });
              projectWorkspaceRoot = safe.absolutePath;
            } catch {
              projectWorkspaceRoot = baseRoot;
            }
          }

          if (body.action === "set_task_model") {
            const target = current.tasks.find((t) => t.id === body.taskId);
            if (!target) {
              return Response.json({ ok: false, error: "Task not found in run." }, { status: 404 });
            }
            await updateTaskState(
              target.id,
              { modelId: body.modelId ? body.modelId.trim() : null },
              sql,
            );
            const snapshot = await getRunSnapshotForUser(user.id, current.run.id, sql);
            return Response.json({ ok: true, snapshot });
          }

          if (body.action === "cancel") {
            await updateRunState(current.run.id, { status: "cancelled", completed: true }, sql);
            await appendExecutionEvent(
              {
                runId: current.run.id,
                projectId: current.run.projectId,
                agentId: "supervisor",
                eventType: "run.cancelled",
                summary: "Run cancelled by user.",
              },
              sql,
            );
            const snapshot = await getRunSnapshotForUser(user.id, current.run.id, sql);
            return Response.json({ ok: true, snapshot });
          }

          if (body.action === "reject_task") {
            const target = current.tasks.find((t) => t.id === body.taskId);
            if (!target) {
              return Response.json({ ok: false, error: "Task not found in run." }, { status: 404 });
            }
            if (body.approvalId) {
              await decideApprovalRequest(
                { id: body.approvalId, userId: user.id, decision: "denied" },
                sql,
              ).catch(() => null);
            }
            await updateTaskState(
              target.id,
              {
                status: "cancelled",
                verificationStage: "blocked",
                error: "Approval rejected by user.",
              },
              sql,
            );
            await appendExecutionEvent(
              {
                runId: current.run.id,
                taskId: target.id,
                projectId: current.run.projectId,
                agentId: target.assignedAgent,
                eventType: "task.rejected",
                summary: `Human rejected approval for ${target.title}`,
              },
              sql,
            );
            await updateRunState(current.run.id, { status: "paused" }, sql);
            const snapshot = await getRunSnapshotForUser(user.id, current.run.id, sql);
            const approvals = await listApprovalRequests(user.id, { runId: current.run.id }, sql).catch(
              () => [],
            );
            return Response.json({ ok: true, snapshot, approvals });
          }

          if (body.action === "approve_task") {
            const target = current.tasks.find((t) => t.id === body.taskId);
            if (!target) {
              return Response.json({ ok: false, error: "Task not found in run." }, { status: 404 });
            }
            if (body.approvalId) {
              await decideApprovalRequest(
                { id: body.approvalId, userId: user.id, decision: "approved" },
                sql,
              ).catch(() => null);
            }
            await updateTaskState(target.id, { status: "ready" }, sql);
            await appendExecutionEvent(
              {
                runId: current.run.id,
                taskId: target.id,
                projectId: current.run.projectId,
                agentId: target.assignedAgent,
                eventType: "task.approved",
                summary: `Human approved gated execution for ${target.title}`,
              },
              sql,
            );
            const snapshot = await continueAutonomousExecution({
              runId: current.run.id,
              userId: user.id,
              keys,
              preferredModelId: body.preferredModelId,
              fallbackPolicy,
              userSettings,
              roleModels,
              taskModels: body.taskModels,
              workspaceRoot: projectWorkspaceRoot,
              sqlOverride: sql,
              approvedTaskIds: new Set([target.id]),
            });
            const approvals = await listApprovalRequests(user.id, { runId: current.run.id }, sql).catch(
              () => [],
            );
            return Response.json({ ok: true, snapshot, approvals });
          }

          if (body.action === "execute") {
            const snapshot = await continueAutonomousExecution({
              runId: current.run.id,
              userId: user.id,
              keys,
              preferredModelId: body.preferredModelId,
              fallbackPolicy,
              userSettings,
              roleModels,
              taskModels: body.taskModels,
              workspaceRoot: projectWorkspaceRoot,
              sqlOverride: sql,
            });
            const approvals = await listApprovalRequests(user.id, { runId: current.run.id }, sql).catch(
              () => [],
            );
            return Response.json({ ok: true, snapshot, approvals });
          }

          return Response.json({ ok: false, error: "Unsupported action." }, { status: 400 });
        } catch (err) {
          return errReply(err);
        }
      },
    },
  },
});
