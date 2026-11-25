import { createFileRoute } from "@tanstack/react-router";
import { UnauthorizedError } from "@/lib/auth/verify.server";
import {
  ProjectForbiddenError,
  ProjectNotFoundError,
  ProjectValidationError,
  deleteProjectForUser,
  getProjectForUser,
  updateProjectForUser,
} from "@/modules/projects/projects.server";
import { requireApiUser } from "@/modules/security/auth-session.server";
import { redactSecrets } from "@/modules/security/redact";

function errorResponse(err: unknown) {
  if (err instanceof UnauthorizedError) {
    return Response.json({ ok: false, error: "Authentication required." }, { status: 401 });
  }
  if (err instanceof ProjectForbiddenError) {
    return Response.json({ ok: false, error: err.message }, { status: 403 });
  }
  if (err instanceof ProjectNotFoundError) {
    return Response.json({ ok: false, error: err.message }, { status: 404 });
  }
  if (err instanceof ProjectValidationError) {
    return Response.json({ ok: false, error: err.message }, { status: 400 });
  }
  const msg = redactSecrets(err instanceof Error ? err.message : "Project operation failed.");
  return Response.json({ ok: false, error: msg }, { status: 500 });
}

export const Route = createFileRoute("/api/projects/$id")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const user = await requireApiUser(request);
          const project = await getProjectForUser(user.id, params.id);
          return Response.json({ ok: true, project });
        } catch (err) {
          return errorResponse(err);
        }
      },

      PATCH: async ({ request, params }) => {
        try {
          const user = await requireApiUser(request);
          const body = (await request.json().catch(() => null)) as unknown;
          if (!body || typeof body !== "object") {
            return Response.json({ ok: false, error: "Invalid JSON payload." }, { status: 400 });
          }
          const project = await updateProjectForUser(user.id, params.id, body);
          return Response.json({ ok: true, project });
        } catch (err) {
          return errorResponse(err);
        }
      },

      DELETE: async ({ request, params }) => {
        try {
          const user = await requireApiUser(request);
          const res = await deleteProjectForUser(user.id, params.id);
          return Response.json({ ok: true, ...res });
        } catch (err) {
          return errorResponse(err);
        }
      },
    },
  },
});
