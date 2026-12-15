import { createFileRoute } from "@tanstack/react-router";
import { UnauthorizedError } from "@/lib/auth/verify.server";
import { getSql } from "@/lib/db";
import {
  CustomAgentForbiddenError,
  CustomAgentNotFoundError,
  CustomAgentValidationError,
  RollbackCustomAgentInputSchema,
  createCustomAgentForUser,
  deleteCustomAgentForUser,
  listCustomAgentVersions,
  listCustomAgentsForUser,
  rollbackCustomAgentVersion,
  updateCustomAgentForUser,
} from "@/modules/agents/custom-agents.server";
import { requireApiUser } from "@/modules/security/auth-session.server";

function handleCustomAgentError(err: unknown, fallbackMessage: string) {
  if (err instanceof CustomAgentForbiddenError) {
    return Response.json({ ok: false, error: err.message }, { status: 403 });
  }
  if (err instanceof CustomAgentNotFoundError) {
    return Response.json({ ok: false, error: err.message }, { status: 404 });
  }
  if (err instanceof CustomAgentValidationError) {
    return Response.json({ ok: false, error: err.message }, { status: 400 });
  }
  return Response.json(
    { ok: false, error: err instanceof Error ? err.message : fallbackMessage },
    { status: 500 },
  );
}

export const Route = createFileRoute("/api/agents/custom")({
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
        const versionsAgentId = new URL(request.url).searchParams.get("versions")?.trim();
        if (versionsAgentId) {
          try {
            const versions = await listCustomAgentVersions(user.id, versionsAgentId, sql);
            return Response.json({ ok: true, versions });
          } catch (err) {
            return handleCustomAgentError(err, "Failed to load agent version history.");
          }
        }

        const agents = await listCustomAgentsForUser(user.id, sql);
        return Response.json({ ok: true, agents });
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

        const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
        if (!body) {
          return Response.json({ ok: false, error: "Invalid JSON body." }, { status: 400 });
        }

        const sql = await getSql();
        try {
          if (body.action === "rollback") {
            const parsed = RollbackCustomAgentInputSchema.safeParse(body);
            if (!parsed.success) {
              return Response.json(
                { ok: false, error: parsed.error.issues[0]?.message || "Invalid rollback payload." },
                { status: 400 },
              );
            }
            const agent = await rollbackCustomAgentVersion(
              user.id,
              parsed.data.agentId,
              parsed.data.version,
              sql,
            );
            return Response.json({ ok: true, agent });
          }

          if (body.action === "update" || typeof body.id === "string") {
            const agent = await updateCustomAgentForUser(user.id, body, sql);
            return Response.json({ ok: true, agent });
          }

          const agent = await createCustomAgentForUser(user, body, sql);
          return Response.json({ ok: true, agent }, { status: 201 });
        } catch (err) {
          return handleCustomAgentError(err, "Failed to save custom agent.");
        }
      },

      PATCH: async ({ request }) => {
        let user;
        try {
          user = await requireApiUser(request);
        } catch (err) {
          if (err instanceof UnauthorizedError) {
            return Response.json({ ok: false, error: "Authentication required." }, { status: 401 });
          }
          return Response.json({ ok: false, error: "Authentication error." }, { status: 500 });
        }

        const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
        if (!body) {
          return Response.json({ ok: false, error: "Invalid JSON body." }, { status: 400 });
        }

        const idFromQuery = new URL(request.url).searchParams.get("id")?.trim();
        const sql = await getSql();
        try {
          const agent = await updateCustomAgentForUser(
            user.id,
            idFromQuery && typeof body.id !== "string" ? { ...body, id: idFromQuery } : body,
            sql,
          );
          return Response.json({ ok: true, agent });
        } catch (err) {
          return handleCustomAgentError(err, "Failed to update custom agent.");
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

        const idFromQuery = new URL(request.url).searchParams.get("id")?.trim();
        const body = idFromQuery
          ? null
          : ((await request.json().catch(() => null)) as { id?: string } | null);
        const agentId = idFromQuery || body?.id?.trim();
        if (!agentId) {
          return Response.json({ ok: false, error: "Agent id is required." }, { status: 400 });
        }

        const sql = await getSql();
        try {
          await deleteCustomAgentForUser(user.id, agentId, sql);
          return Response.json({ ok: true });
        } catch (err) {
          return handleCustomAgentError(err, "Failed to delete custom agent.");
        }
      },
    },
  },
});
