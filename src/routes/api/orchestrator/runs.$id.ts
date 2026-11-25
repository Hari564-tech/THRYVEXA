import { createFileRoute } from "@tanstack/react-router";
import { UnauthorizedError } from "@/lib/auth/verify.server";
import { env } from "@/lib/env.server";
import { extractOpenRouterByokKey } from "@/modules/model-gateway/executor.server";
import { continueAutonomousExecution } from "@/modules/orchestrator/engine.server";
import {
  appendExecutionEvent,
  getRunSnapshotForUser,
  updateRunState,
  updateTaskState,
} from "@/modules/orchestrator/runs.server";
import { ProjectForbiddenError, ProjectNotFoundError } from "@/modules/projects/projects.server";
import { requireApiUser } from "@/modules/security/auth-session.server";
import { redactSecrets } from "@/modules/security/redact";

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
          const snapshot = await getRunSnapshotForUser(user.id, params.id);
          return Response.json({ ok: true, snapshot });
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
          action?: "execute" | "approve_task" | "reject_task" | "cancel";
          taskId?: string;
          preferredModelId?: string;
        } | null;

        if (!body?.action) {
          return Response.json({ ok: false, error: "Action is required." }, { status: 400 });
        }

        try {
          const current = await getRunSnapshotForUser(user.id, params.id);
          const keys = {
            openrouterKey: extractOpenRouterByokKey(request) ?? env("OPENROUTER_API_KEY"),
            groqKey: env("GROQ_API_KEY"),
            geminiKey: env("GEMINI_API_KEY"),
          };

          if (body.action === "cancel") {
            await updateRunState(current.run.id, { status: "cancelled", completed: true });
            await appendExecutionEvent({
              runId: current.run.id,
              projectId: current.run.projectId,
              agentId: "supervisor",
              eventType: "run.cancelled",
              summary: "Run cancelled by user.",
            });
            const snapshot = await getRunSnapshotForUser(user.id, current.run.id);
            return Response.json({ ok: true, snapshot });
          }

          if (body.action === "reject_task") {
            const target = current.tasks.find((t) => t.id === body.taskId);
            if (!target) {
              return Response.json({ ok: false, error: "Task not found in run." }, { status: 404 });
            }
            await updateTaskState(target.id, {
              status: "cancelled",
              verificationStage: "blocked",
              error: "Approval rejected by user.",
            });
            await appendExecutionEvent({
              runId: current.run.id,
              taskId: target.id,
              projectId: current.run.projectId,
              agentId: target.assignedAgent,
              eventType: "task.rejected",
              summary: `Human rejected approval for ${target.title}`,
            });
            await updateRunState(current.run.id, { status: "paused" });
            const snapshot = await getRunSnapshotForUser(user.id, current.run.id);
            return Response.json({ ok: true, snapshot });
          }

          if (body.action === "approve_task") {
            const target = current.tasks.find((t) => t.id === body.taskId);
            if (!target) {
              return Response.json({ ok: false, error: "Task not found in run." }, { status: 404 });
            }
            await updateTaskState(target.id, { status: "ready" });
            await appendExecutionEvent({
              runId: current.run.id,
              taskId: target.id,
              projectId: current.run.projectId,
              agentId: target.assignedAgent,
              eventType: "task.approved",
              summary: `Human approved gated execution for ${target.title}`,
            });
            const snapshot = await continueAutonomousExecution({
              runId: current.run.id,
              userId: user.id,
              keys,
              preferredModelId: body.preferredModelId,
              approvedTaskIds: new Set([target.id]),
            });
            return Response.json({ ok: true, snapshot });
          }

          if (body.action === "execute") {
            const snapshot = await continueAutonomousExecution({
              runId: current.run.id,
              userId: user.id,
              keys,
              preferredModelId: body.preferredModelId,
            });
            return Response.json({ ok: true, snapshot });
          }

          return Response.json({ ok: false, error: "Unsupported action." }, { status: 400 });
        } catch (err) {
          return errReply(err);
        }
      },
    },
  },
});
