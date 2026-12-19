import { createFileRoute } from "@tanstack/react-router";
import { UnauthorizedError } from "@/lib/auth/verify.server";
import {
  listWorkspaceTree,
  readWorkspaceFile,
  searchWorkspaceText,
} from "@/modules/file-system/workspace-reader.server";
import {
  FileConflictError,
  ProtectedPathError,
  createWorkspaceDirectoryMutation,
  deleteWorkspaceFileMutation,
  listChangeSets,
  patchWorkspaceFileMutation,
  renameWorkspaceFileMutation,
  rollbackChangeSet,
  writeWorkspaceFileMutation,
} from "@/modules/file-system/workspace-writer.server";
import { applyChangeSet, GitPolicyError, rejectChangeSet } from "@/modules/git/git.server";
import { ensureOrchestrationProject } from "@/modules/orchestrator/runs.server";
import { ProjectForbiddenError } from "@/modules/projects/projects.server";
import { requireApiUser } from "@/modules/security/auth-session.server";
import { PathSecurityError } from "@/modules/security/path-guard";
import { redactSecrets } from "@/modules/security/redact";
import {
  getActiveWorkspaceDisplayName,
  resolveActiveWorkspaceRoot,
} from "@/modules/workspace/workspace-root.server";

function errStatus(err: unknown): number {
  if (err instanceof UnauthorizedError) return 401;
  if (
    err instanceof PathSecurityError ||
    err instanceof ProtectedPathError ||
    err instanceof ProjectForbiddenError ||
    err instanceof GitPolicyError
  ) {
    return 403;
  }
  if (err instanceof FileConflictError) return 409;
  return 400;
}

export const Route = createFileRoute("/api/ide-files")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const url = new URL(request.url);
        const action = url.searchParams.get("action") ?? "tree";
        const workspaceRoot = resolveActiveWorkspaceRoot();

        try {
          const user = await requireApiUser(request);

          if (action === "tree") {
            const tree = listWorkspaceTree(workspaceRoot, 5);
            return Response.json({
              ok: true,
              rootName: getActiveWorkspaceDisplayName(workspaceRoot),
              workspaceRoot,
              ...tree,
            });
          }

          if (action === "read") {
            const path = url.searchParams.get("path") ?? "";
            const file = readWorkspaceFile(workspaceRoot, path);
            return Response.json({ ok: true, file });
          }

          if (action === "search") {
            const q = url.searchParams.get("q") ?? "";
            const matches = searchWorkspaceText(workspaceRoot, q, 60);
            return Response.json({ ok: true, matches });
          }

          if (action === "changes") {
            const project = await ensureOrchestrationProject(user, url.searchParams.get("projectId"));
            const changes = await listChangeSets(user.id, project.id);
            return Response.json({ ok: true, changes });
          }

          return Response.json({ ok: false, error: "Unsupported action." }, { status: 400 });
        } catch (err) {
          const message = redactSecrets(err instanceof Error ? err.message : "File operation failed.");
          return Response.json({ ok: false, error: message }, { status: errStatus(err) });
        }
      },

      POST: async ({ request }) => {
        const workspaceRoot = resolveActiveWorkspaceRoot();
        try {
          const user = await requireApiUser(request);
          const body = (await request.json().catch(() => null)) as {
            action?: "write" | "create" | "patch" | "rename" | "delete" | "rollback" | "apply" | "reject" | "mkdir";
            projectId?: string;
            path?: string;
            content?: string;
            expectedSha256?: string | null;
            search?: string;
            replace?: string;
            fromPath?: string;
            toPath?: string;
            changeSetId?: string;
          } | null;

          if (!body?.action) {
            return Response.json({ ok: false, error: "Action is required." }, { status: 400 });
          }

          const project = await ensureOrchestrationProject(user, body.projectId);

          if (body.action === "write" || body.action === "create") {
            if (typeof body.path !== "string" || typeof body.content !== "string") {
              return Response.json({ ok: false, error: "path and content strings are required." }, { status: 400 });
            }
            const result = await writeWorkspaceFileMutation({
              userId: user.id,
              projectId: project.id,
              workspaceRoot,
              path: body.path,
              content: body.content,
              mode: body.action,
              expectedSha256: body.expectedSha256 ?? null,
            });
            return Response.json({ ok: true, ...result }, { status: body.action === "create" ? 201 : 200 });
          }

          if (body.action === "patch") {
            if (
              typeof body.path !== "string" ||
              typeof body.search !== "string" ||
              typeof body.replace !== "string"
            ) {
              return Response.json({ ok: false, error: "path, search, and replace are required." }, { status: 400 });
            }
            const result = await patchWorkspaceFileMutation({
              userId: user.id,
              projectId: project.id,
              workspaceRoot,
              path: body.path,
              search: body.search,
              replace: body.replace,
            });
            return Response.json({ ok: true, ...result });
          }

          if (body.action === "rename") {
            if (typeof body.fromPath !== "string" || typeof body.toPath !== "string") {
              return Response.json({ ok: false, error: "fromPath and toPath are required." }, { status: 400 });
            }
            const result = await renameWorkspaceFileMutation({
              userId: user.id,
              projectId: project.id,
              workspaceRoot,
              fromPath: body.fromPath,
              toPath: body.toPath,
            });
            return Response.json({ ok: true, ...result });
          }

          if (body.action === "delete") {
            if (typeof body.path !== "string") {
              return Response.json({ ok: false, error: "path is required." }, { status: 400 });
            }
            const result = await deleteWorkspaceFileMutation({
              userId: user.id,
              projectId: project.id,
              workspaceRoot,
              path: body.path,
            });
            return Response.json({ ok: true, ...result });
          }

          if (body.action === "mkdir") {
            if (typeof body.path !== "string" || !body.path.trim()) {
              return Response.json({ ok: false, error: "path is required." }, { status: 400 });
            }
            const result = await createWorkspaceDirectoryMutation({
              userId: user.id,
              projectId: project.id,
              workspaceRoot,
              path: body.path,
            });
            return Response.json({ ok: true, ...result }, { status: 201 });
          }

          if (body.action === "rollback") {
            if (typeof body.changeSetId !== "string" || !body.changeSetId.trim()) {
              return Response.json({ ok: false, error: "changeSetId is required." }, { status: 400 });
            }
            const result = await rollbackChangeSet(user.id, project.id, body.changeSetId.trim(), workspaceRoot);
            return Response.json({ ok: true, ...result });
          }

          if (body.action === "apply") {
            if (typeof body.changeSetId !== "string" || !body.changeSetId.trim()) {
              return Response.json({ ok: false, error: "changeSetId is required." }, { status: 400 });
            }
            const result = await applyChangeSet(user.id, project.id, body.changeSetId.trim(), workspaceRoot);
            return Response.json({ ok: true, ...result });
          }

          if (body.action === "reject") {
            if (typeof body.changeSetId !== "string" || !body.changeSetId.trim()) {
              return Response.json({ ok: false, error: "changeSetId is required." }, { status: 400 });
            }
            const result = await rejectChangeSet(user.id, project.id, body.changeSetId.trim());
            return Response.json({ ok: true, ...result });
          }

          return Response.json({ ok: false, error: "Unsupported file action." }, { status: 400 });
        } catch (err) {
          const message = redactSecrets(err instanceof Error ? err.message : "File mutation failed.");
          return Response.json({ ok: false, error: message }, { status: errStatus(err) });
        }
      },
    },
  },
});
