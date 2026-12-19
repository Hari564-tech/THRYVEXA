import { mkdirSync } from "node:fs";
import { createFileRoute } from "@tanstack/react-router";
import { UnauthorizedError } from "@/lib/auth/verify.server";
import { getSql } from "@/lib/db";
import {
  FileConflictError,
  ProtectedPathError,
} from "@/modules/file-system/workspace-writer.server";
import { loadMergedGatewayKeys } from "@/modules/model-gateway/provider-vault.server";
import type { RoutingMode } from "@/modules/model-gateway/types";
import { runSelfCorrectionRepairLoop } from "@/modules/orchestrator/repair-loop.server";
import type { ProjectCheckKind } from "@/modules/verifier/project-verifier.server";
import { ensureOrchestrationProject } from "@/modules/orchestrator/runs.server";
import { ProjectForbiddenError, ProjectNotFoundError } from "@/modules/projects/projects.server";
import { requireApiUser } from "@/modules/security/auth-session.server";
import { PathSecurityError, resolveSafeWorkspacePath } from "@/modules/security/path-guard";
import { redactSecrets } from "@/modules/security/redact";
import {
  CommandApprovalRequiredError,
  CommandBlockedError,
} from "@/modules/terminal/runner.server";
import { getUserSettings } from "@/modules/settings/user-settings.server";
import { resolveActiveWorkspaceRoot } from "@/modules/workspace/workspace-root.server";

export const Route = createFileRoute("/api/orchestrator/repair")({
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

        const body = (await request.json().catch(() => null)) as {
          projectId?: string;
          command?: string;
          checks?: ProjectCheckKind[];
          useProjectVerifier?: boolean;
          targetFile?: string;
          routingMode?: RoutingMode;
          preferredModelId?: string;
          maxIterations?: number;
          approved?: boolean;
        } | null;

        const sql = await getSql();
        try {
          const project = await ensureOrchestrationProject(user, body?.projectId, sql);
          const userSettings = await getUserSettings(user, sql).catch(() => null);
          const keys = await loadMergedGatewayKeys(sql, user.id, request, userSettings);
          const baseRoot = resolveActiveWorkspaceRoot();
          let projectWorkspaceRoot = baseRoot;
          if (project.workspacePath && project.workspacePath !== ".") {
            try {
              const safe = resolveSafeWorkspacePath(baseRoot, project.workspacePath);
              mkdirSync(safe.absolutePath, { recursive: true });
              projectWorkspaceRoot = safe.absolutePath;
            } catch {
              projectWorkspaceRoot = baseRoot;
            }
          }
          const report = await runSelfCorrectionRepairLoop({
            userId: user.id,
            projectId: project.id,
            workspaceRoot: projectWorkspaceRoot,
            command: body?.command,
            checks: body?.checks,
            useProjectVerifier: body?.useProjectVerifier,
            targetFile: body?.targetFile,
            routingMode: body?.routingMode,
            preferredModelId: body?.preferredModelId,
            maxIterations: body?.maxIterations,
            approved: body?.approved,
            keys,
            sqlOverride: sql,
          });
          return Response.json(report);
        } catch (err) {
          if (err instanceof ProjectForbiddenError) {
            return Response.json({ ok: false, error: err.message }, { status: 403 });
          }
          if (err instanceof ProjectNotFoundError) {
            return Response.json({ ok: false, error: err.message }, { status: 404 });
          }
          if (
            err instanceof CommandBlockedError ||
            err instanceof PathSecurityError ||
            err instanceof ProtectedPathError
          ) {
            return Response.json({ ok: false, error: err.message }, { status: 403 });
          }
          if (err instanceof CommandApprovalRequiredError || err instanceof FileConflictError) {
            return Response.json({ ok: false, error: err.message }, { status: 409 });
          }
          return Response.json(
            { ok: false, error: redactSecrets(err instanceof Error ? err.message : "Auto-repair failed.") },
            { status: 500 },
          );
        }
      },
    },
  },
});
