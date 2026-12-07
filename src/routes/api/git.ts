import { createFileRoute } from "@tanstack/react-router";
import { UnauthorizedError } from "@/lib/auth/verify.server";
import { getSql } from "@/lib/db";
import {
  GitApprovalRequiredError,
  GitPolicyError,
  createLocalGitCommit,
  createPullRequestWithApproval,
  getWorkspaceGitStatus,
  pushBranchWithApproval,
} from "@/modules/git/git.server";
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

        const snapshot = await getWorkspaceGitStatus(resolveActiveWorkspaceRoot());
        return Response.json(snapshot);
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
          action?: "commit" | "push" | "create_pr";
          message?: string;
          paths?: string[];
          title?: string;
          body?: string;
          approved?: boolean;
        } | null;

        const sql = await getSql();
        await ensureProjectUserProfile(sql, user);

        const activeRoot = resolveActiveWorkspaceRoot();

        try {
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
