import { createFileRoute } from "@tanstack/react-router";
import { UnauthorizedError } from "@/lib/auth/verify.server";
import { getSql } from "@/lib/db";
import {
  deleteProjectEnvVar,
  DeployValidationError,
  listProjectEnvVars,
  upsertProjectEnvVar,
} from "@/modules/deploy/engine.server";
import { ensureOrchestrationProject } from "@/modules/orchestrator/runs.server";
import {
  ensureProjectUserProfile,
  ProjectForbiddenError,
  ProjectNotFoundError,
} from "@/modules/projects/projects.server";
import { requireApiUser } from "@/modules/security/auth-session.server";
import { redactSecrets } from "@/modules/security/redact";
import type { DeploymentEnvironment, DeploymentTarget } from "@/modules/shared/contracts";

function mapEnvError(err: unknown): Response {
  if (err instanceof DeployValidationError) {
    return Response.json({ ok: false, error: redactSecrets(err.message) }, { status: 400 });
  }
  if (err instanceof ProjectForbiddenError) {
    return Response.json({ ok: false, error: redactSecrets(err.message) }, { status: 403 });
  }
  if (err instanceof ProjectNotFoundError) {
    return Response.json({ ok: false, error: redactSecrets(err.message) }, { status: 404 });
  }
  return Response.json(
    { ok: false, error: redactSecrets(err instanceof Error ? err.message : "Env operation failed.") },
    { status: 500 },
  );
}

export const Route = createFileRoute("/api/deploy/env")({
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
        const requestedProjectId = url.searchParams.get("projectId")?.trim() || null;
        const target = (url.searchParams.get("target")?.trim() || undefined) as DeploymentTarget | undefined;
        const environment = (url.searchParams.get("environment")?.trim() || undefined) as
          | DeploymentEnvironment
          | undefined;

        try {
          const project = await ensureOrchestrationProject(user, requestedProjectId, sql);
          const envVars = await listProjectEnvVars(
            { userId: user.id, projectId: project.id, target, environment },
            sql,
          );
          return Response.json({ ok: true, projectId: project.id, envVars });
        } catch (err) {
          return mapEnvError(err);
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
          envKey?: string;
          key?: string;
          value?: string;
        } | null;

        if (!body || typeof body !== "object") {
          return Response.json({ ok: false, error: "Invalid JSON body." }, { status: 400 });
        }

        const sql = await getSql();
        await ensureProjectUserProfile(sql, user);

        try {
          const project = await ensureOrchestrationProject(user, body.projectId ?? null, sql);
          const envVar = await upsertProjectEnvVar(
            {
              userId: user.id,
              projectId: project.id,
              target: body.target ?? "vercel",
              environment: body.environment ?? "preview",
              envKey: body.envKey ?? body.key ?? "",
              value: body.value ?? "",
            },
            sql,
          );
          return Response.json({ ok: true, envVar }, { status: 201 });
        } catch (err) {
          return mapEnvError(err);
        }
      },

      DELETE: async ({ request }) => {
        let user;
        try {
          user = await requireApiUser(request);
        } catch (err) {
          if (err instanceof UnauthorizedError) {
            return Response.json({ ok: false, error: "Authentication required." }, { status: 401 });
          }
          return Response.json({ ok: false, error: "Authentication error." }, { status: 500 });
        }

        const url = new URL(request.url);
        const body = (await request.json().catch(() => null)) as {
          projectId?: string;
          target?: DeploymentTarget;
          environment?: DeploymentEnvironment;
          envKey?: string;
          key?: string;
        } | null;

        const projectId = url.searchParams.get("projectId") ?? body?.projectId ?? null;
        const target = (url.searchParams.get("target") ?? body?.target ?? "vercel") as DeploymentTarget;
        const environment = (url.searchParams.get("environment") ??
          body?.environment ??
          "preview") as DeploymentEnvironment;
        const envKey = url.searchParams.get("envKey") ?? body?.envKey ?? body?.key ?? "";

        const sql = await getSql();
        await ensureProjectUserProfile(sql, user);

        try {
          const project = await ensureOrchestrationProject(user, projectId, sql);
          const result = await deleteProjectEnvVar(
            {
              userId: user.id,
              projectId: project.id,
              target,
              environment,
              envKey,
            },
            sql,
          );
          return Response.json({ ok: true, ...result });
        } catch (err) {
          return mapEnvError(err);
        }
      },
    },
  },
});
