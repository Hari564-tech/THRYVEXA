import { createFileRoute } from "@tanstack/react-router";
import { UnauthorizedError } from "@/lib/auth/verify.server";
import { getSql } from "@/lib/db";
import {
  DeployApprovalRequiredError,
  DeployValidationError,
  executeDeployment,
  getDeployment,
  listDeployments,
} from "@/modules/deploy/engine.server";
import { ensureOrchestrationProject } from "@/modules/orchestrator/runs.server";
import {
  ensureProjectUserProfile,
  ProjectForbiddenError,
  ProjectNotFoundError,
} from "@/modules/projects/projects.server";
import {
  ApprovalConflictError,
  ApprovalDeniedError,
  ApprovalNotFoundError,
} from "@/modules/security/approvals.server";
import { requireApiUser } from "@/modules/security/auth-session.server";
import { redactSecrets } from "@/modules/security/redact";
import type { DeploymentEnvironment, DeploymentTarget } from "@/modules/shared/contracts";
import { recordRunnerAudit } from "@/modules/terminal/runner.server";
import { resolveActiveWorkspaceRoot } from "@/modules/workspace/workspace-root.server";

function mapDeployError(err: unknown): Response {
  if (err instanceof DeployApprovalRequiredError) {
    return Response.json(
      {
        ok: false,
        requiresApproval: true,
        approvalId: err.approvalId,
        artifactHash: err.artifactHash,
        deployment: err.deployment,
        error: redactSecrets(err.message),
      },
      { status: 409 },
    );
  }
  if (err instanceof ApprovalConflictError) {
    return Response.json({ ok: false, error: redactSecrets(err.message) }, { status: 409 });
  }
  if (err instanceof ApprovalDeniedError || err instanceof ProjectForbiddenError) {
    return Response.json({ ok: false, error: redactSecrets(err.message) }, { status: 403 });
  }
  if (err instanceof ApprovalNotFoundError || err instanceof ProjectNotFoundError) {
    return Response.json({ ok: false, error: redactSecrets(err.message) }, { status: 404 });
  }
  if (err instanceof DeployValidationError) {
    return Response.json({ ok: false, error: redactSecrets(err.message) }, { status: 400 });
  }
  return Response.json(
    { ok: false, error: redactSecrets(err instanceof Error ? err.message : "Deployment failed.") },
    { status: 500 },
  );
}

export const Route = createFileRoute("/api/deploy/execute")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        let user;
        try {
          user = await requireApiUser(request);
        } catch (err) {
          if (err instanceof UnauthorizedError) {
            return Response.json({ ok: false, error: "Authentication required." }, { status: 401 });
          }
          return Response.json({ ok: false, error: "Authentication error." }, { status: 500 });
        }

        const sql = await getSql();
        await ensureProjectUserProfile(sql, user);

        const url = new URL(request.url);
        const id = url.searchParams.get("id")?.trim() ?? "";
        const projectId = url.searchParams.get("projectId")?.trim() || undefined;
        const limit = Number(url.searchParams.get("limit")) || 25;

        try {
          if (id) {
            const deployment = await getDeployment(id, user.id, sql);
            if (!deployment) {
              return Response.json({ ok: false, error: "Deployment not found." }, { status: 404 });
            }
            return Response.json({ ok: true, deployment });
          }

          const deployments = await listDeployments(user.id, projectId, limit, sql);
          return Response.json({ ok: true, deployments });
        } catch (err) {
          return mapDeployError(err);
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
          projectId?: string;
          target?: DeploymentTarget;
          environment?: DeploymentEnvironment;
          projectName?: string;
          siteId?: string;
          accountId?: string;
          teamId?: string;
          imageName?: string;
          imageTag?: string;
          pushDocker?: boolean;
          dryRun?: boolean;
          githubOwner?: string;
          githubRepo?: string;
          branch?: string;
          pushChanges?: boolean;
          token?: string;
          apiBaseUrl?: string;
          approvalId?: string | null;
          runId?: string | null;
        } | null;

        if (!body || typeof body !== "object") {
          return Response.json({ ok: false, error: "Invalid JSON request body." }, { status: 400 });
        }

        const sql = await getSql();
        await ensureProjectUserProfile(sql, user);

        try {
          const project = await ensureOrchestrationProject(user, body.projectId, sql);
          const deployment = await executeDeployment(
            {
              userId: user.id,
              projectId: project.id,
              workspaceRoot: resolveActiveWorkspaceRoot(),
              target: body.target ?? "vercel",
              environment: body.environment ?? "preview",
              projectName: body.projectName,
              siteId: body.siteId,
              accountId: body.accountId,
              teamId: body.teamId,
              imageName: body.imageName,
              imageTag: body.imageTag,
              pushDocker: body.pushDocker,
              dryRun: body.dryRun,
              githubOwner: body.githubOwner,
              githubRepo: body.githubRepo,
              branch: body.branch,
              pushChanges: body.pushChanges,
              token: body.token,
              apiBaseUrl: body.apiBaseUrl,
              approvalId: body.approvalId,
              runId: body.runId,
            },
            sql,
          );
          await recordRunnerAudit(
            user.id,
            `deploy ${deployment.target}:${deployment.environment}`,
            deployment.environment === "production" ? "approval_required" : "write",
            deployment.status === "succeeded",
            sql,
          );
          return Response.json(
            {
              ok: deployment.status === "succeeded",
              deployment,
              error: deployment.error ?? undefined,
            },
            { status: deployment.status === "succeeded" ? 200 : 400 },
          );
        } catch (err) {
          return mapDeployError(err);
        }
      },
    },
  },
});
