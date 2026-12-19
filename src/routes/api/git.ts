import { createFileRoute } from "@tanstack/react-router";
import { UnauthorizedError } from "@/lib/auth/verify.server";
import { getSql } from "@/lib/db";
import { rollbackChangeSet } from "@/modules/file-system/workspace-writer.server";
import {
  GitApprovalRequiredError,
  GitPolicyError,
  applyChangeSet,
  applyUnifiedPatch,
  createLocalGitCommit,
  createPullRequestWithApproval,
  getWorkspaceGitDiff,
  getWorkspaceGitStatus,
  pushBranchWithApproval,
  rejectChangeSet,
  revertWorkingTreeFile,
} from "@/modules/git/git.server";
import { ensureOrchestrationProject } from "@/modules/orchestrator/runs.server";
import { ensureProjectUserProfile } from "@/modules/projects/projects.server";
import { requireApiUser } from "@/modules/security/auth-session.server";
import { PathSecurityError } from "@/modules/security/path-guard";
import { redactSecrets } from "@/modules/security/redact";
import { recordRunnerAudit } from "@/modules/terminal/runner.server";
import { resolveActiveWorkspaceRoot } from "@/modules/workspace/workspace-root.server";

export const Route = createFileRoute("/api/git")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          await requireApiUser(request);
        } catch (err) {
          if (err instanceof UnauthorizedError) {
            return Response.json({ ok: false, error: "Authentication required." }, { status: 401 });
          }
          return Response.json({ ok: false, error: "Authentication error." }, { status: 500 });
        }

        const url = new URL(request.url);
        const action = url.searchParams.get("action")?.trim() ?? "";
        const activeRoot = resolveActiveWorkspaceRoot();

        try {
          if (action === "diff") {
            const diff = await getWorkspaceGitDiff(activeRoot, {
              path: url.searchParams.get("path") ?? undefined,
              staged: url.searchParams.get("staged") === "true",
            });
            return Response.json(diff);
          }

          const snapshot = await getWorkspaceGitStatus(activeRoot);
          return Response.json(snapshot);
        } catch (err) {
          if (err instanceof PathSecurityError || err instanceof GitPolicyError) {
            return Response.json({ ok: false, error: err.message }, { status: 403 });
          }
          return Response.json(
            { ok: false, error: redactSecrets(err instanceof Error ? err.message : "Git query failed.") },
            { status: 500 },
          );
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
          action?:
            | "commit"
            | "push"
            | "create_pr"
            | "diff"
            | "revert_file"
            | "apply_patch"
            | "apply_changeset"
            | "reject_changeset"
            | "rollback_changeset";
          message?: string;
          paths?: string[];
          path?: string;
          staged?: boolean;
          patch?: string;
          changeSetId?: string;
          projectId?: string;
          title?: string;
          body?: string;
          approved?: boolean;
        } | null;

        const sql = await getSql();
        await ensureProjectUserProfile(sql, user);

        const activeRoot = resolveActiveWorkspaceRoot();

        try {
          if (body?.action === "diff") {
            const diff = await getWorkspaceGitDiff(activeRoot, {
              path: body.path,
              staged: Boolean(body.staged),
            });
            return Response.json(diff);
          }

          if (body?.action === "revert_file") {
            if (!body.path?.trim()) {
              return Response.json({ ok: false, error: "path is required." }, { status: 400 });
            }
            const res = await revertWorkingTreeFile(activeRoot, body.path);
            await recordRunnerAudit(user.id, `git revert ${res.path}`, "write", res.ok, sql);
            return Response.json(res, { status: res.ok ? 200 : 400 });
          }

          if (body?.action === "apply_patch") {
            if (!body.patch?.trim()) {
              return Response.json({ ok: false, error: "patch is required." }, { status: 400 });
            }
            const res = await applyUnifiedPatch(activeRoot, body.patch);
            await recordRunnerAudit(user.id, `git apply`, "write", res.ok, sql);
            return Response.json(res, { status: res.ok ? 200 : 400 });
          }

          if (body?.action === "apply_changeset") {
            if (!body.changeSetId?.trim()) {
              return Response.json({ ok: false, error: "changeSetId is required." }, { status: 400 });
            }
            const project = await ensureOrchestrationProject(user, body.projectId);
            const res = await applyChangeSet(user.id, project.id, body.changeSetId.trim(), activeRoot, sql);
            await recordRunnerAudit(user.id, `changeset apply ${body.changeSetId}`, "write", true, sql);
            return Response.json({ ok: true, ...res });
          }

          if (body?.action === "reject_changeset") {
            if (!body.changeSetId?.trim()) {
              return Response.json({ ok: false, error: "changeSetId is required." }, { status: 400 });
            }
            const project = await ensureOrchestrationProject(user, body.projectId);
            const res = await rejectChangeSet(user.id, project.id, body.changeSetId.trim(), sql);
            await recordRunnerAudit(user.id, `changeset reject ${body.changeSetId}`, "write", true, sql);
            return Response.json({ ok: true, ...res });
          }

          if (body?.action === "rollback_changeset") {
            if (!body.changeSetId?.trim()) {
              return Response.json({ ok: false, error: "changeSetId is required." }, { status: 400 });
            }
            const project = await ensureOrchestrationProject(user, body.projectId);
            const res = await rollbackChangeSet(user.id, project.id, body.changeSetId.trim(), activeRoot, sql);
            await recordRunnerAudit(user.id, `changeset rollback ${body.changeSetId}`, "write", true, sql);
            return Response.json({ ok: true, ...res });
          }

          if (body?.action === "commit") {
            const res = await createLocalGitCommit({
              workspaceRoot: activeRoot,
              message: body.message ?? "",
              paths: body.paths,
            });
            await recordRunnerAudit(user.id, `git commit`, "write", res.ok, sql);
            return Response.json(res, { status: res.ok ? 200 : 400 });
          }

          if (body?.action === "push") {
            const res = await pushBranchWithApproval({
              workspaceRoot: activeRoot,
              approved: Boolean(body.approved),
            });
            await recordRunnerAudit(user.id, `git push ${res.branch}`, "approval_required", res.ok, sql);
            return Response.json(res, { status: res.ok ? 200 : 400 });
          }

          if (body?.action === "create_pr") {
            const res = await createPullRequestWithApproval({
              workspaceRoot: activeRoot,
              title: body.title ?? "",
              body: body.body,
              approved: Boolean(body.approved),
            });
            await recordRunnerAudit(user.id, `gh pr create`, "approval_required", res.ok, sql);
            return Response.json(res, { status: res.ok ? 200 : 400 });
          }

          return Response.json({ ok: false, error: "Unsupported Git action." }, { status: 400 });
        } catch (err) {
          if (err instanceof GitApprovalRequiredError) {
            return Response.json({ ok: false, requiresApproval: true, error: err.message }, { status: 409 });
          }
          if (err instanceof GitPolicyError || err instanceof PathSecurityError) {
            return Response.json({ ok: false, error: err.message }, { status: 403 });
          }
          return Response.json(
            { ok: false, error: redactSecrets(err instanceof Error ? err.message : "Git operation failed.") },
            { status: 500 },
          );
        }
      },
    },
  },
});
