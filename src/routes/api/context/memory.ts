import { createFileRoute } from "@tanstack/react-router";
import { UnauthorizedError } from "@/lib/auth/verify.server";
import { ensureOrchestrationProject } from "@/modules/orchestrator/runs.server";
import {
  deleteProjectMemory,
  indexWorkspaceProject,
  listIndexedFiles,
  listProjectMemory,
  retrieveScopedContext,
  saveProjectMemory,
} from "@/modules/project-context/context.server";
import { ProjectForbiddenError, ProjectNotFoundError } from "@/modules/projects/projects.server";
import { requireApiUser } from "@/modules/security/auth-session.server";
import { redactSecrets } from "@/modules/security/redact";

function handleErr(err: unknown) {
  if (err instanceof UnauthorizedError) {
    return Response.json({ ok: false, error: "Authentication required." }, { status: 401 });
  }
  if (err instanceof ProjectForbiddenError) {
    return Response.json({ ok: false, error: err.message }, { status: 403 });
  }
  if (err instanceof ProjectNotFoundError) {
    return Response.json({ ok: false, error: err.message }, { status: 404 });
  }
  const msg = redactSecrets(err instanceof Error ? err.message : "Context request failed.");
  return Response.json({ ok: false, error: msg }, { status: 400 });
}

export const Route = createFileRoute("/api/context/memory")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const user = await requireApiUser(request);
          const url = new URL(request.url);
          const project = await ensureOrchestrationProject(user, url.searchParams.get("projectId"));
          const [memories, files] = await Promise.all([
            listProjectMemory(user.id, project.id),
            listIndexedFiles(user.id, project.id),
          ]);
          return Response.json({
            ok: true,
            projectId: project.id,
            projectName: project.name,
            memories,
            files: files.slice(0, 80),
            indexedFilesCount: files.length,
          });
        } catch (err) {
          return handleErr(err);
        }
      },

      POST: async ({ request }) => {
        try {
          const user = await requireApiUser(request);
          const body = (await request.json().catch(() => null)) as {
            action?: "index_workspace" | "save_memory" | "delete_memory" | "query_context";
            projectId?: string;
            scope?: string;
            title?: string;
            content?: string;
            memoryId?: string;
            query?: string;
          } | null;

          if (!body?.action) {
            return Response.json({ ok: false, error: "Action is required." }, { status: 400 });
          }

          const project = await ensureOrchestrationProject(user, body.projectId);

          if (body.action === "index_workspace") {
            const stats = await indexWorkspaceProject(user.id, project.id);
            const files = await listIndexedFiles(user.id, project.id);
            return Response.json({
              ok: true,
              projectId: project.id,
              ...stats,
              files: files.slice(0, 80),
            });
          }

          if (body.action === "save_memory") {
            const memory = await saveProjectMemory(user.id, project.id, {
              projectId: project.id,
              scope: body.scope,
              title: body.title,
              content: body.content,
            });
            return Response.json({ ok: true, memory }, { status: 201 });
          }

          if (body.action === "delete_memory") {
            if (!body.memoryId?.trim()) {
              return Response.json({ ok: false, error: "memoryId is required." }, { status: 400 });
            }
            await deleteProjectMemory(user.id, project.id, body.memoryId.trim());
            return Response.json({ ok: true });
          }

          if (body.action === "query_context") {
            const result = await retrieveScopedContext({
              userId: user.id,
              projectId: project.id,
              query: body.query ?? "",
            });
            return Response.json({ ok: true, ...result });
          }

          return Response.json({ ok: false, error: "Unsupported context action." }, { status: 400 });
        } catch (err) {
          return handleErr(err);
        }
      },
    },
  },
});
