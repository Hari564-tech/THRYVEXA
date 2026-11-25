import { createFileRoute } from "@tanstack/react-router";
import { UnauthorizedError } from "@/lib/auth/verify.server";
import {
  ProjectValidationError,
  createProjectForUser,
  listProjectsForUser,
} from "@/modules/projects/projects.server";
import { requireApiUser } from "@/modules/security/auth-session.server";
import { redactSecrets } from "@/modules/security/redact";

export const Route = createFileRoute("/api/projects")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const user = await requireApiUser(request);
          const projects = await listProjectsForUser(user.id);
          return Response.json({ ok: true, projects });
        } catch (err) {
          if (err instanceof UnauthorizedError) {
            return Response.json({ ok: false, error: "Authentication required." }, { status: 401 });
          }
          console.error("[projects] list failed", err);
          return Response.json({ ok: false, error: "Unable to load projects." }, { status: 500 });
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

        let body: unknown;
        try {
          body = await request.json();
        } catch {
          return Response.json({ ok: false, error: "Invalid JSON payload." }, { status: 400 });
        }

        try {
          const project = await createProjectForUser(user, body);
          return Response.json({ ok: true, project }, { status: 201 });
        } catch (err) {
          const message = redactSecrets(err instanceof Error ? err.message : "Unable to create project.");
          const status = err instanceof ProjectValidationError ? 400 : 500;
          if (status === 500) console.error("[projects] create failed", err);
          return Response.json({ ok: false, error: message }, { status });
        }
      },
    },
  },
});
