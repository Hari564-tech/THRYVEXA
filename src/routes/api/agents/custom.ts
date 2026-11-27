import { createFileRoute } from "@tanstack/react-router";
import { UnauthorizedError } from "@/lib/auth/verify.server";
import { getSql } from "@/lib/db";
import {
  CustomAgentForbiddenError,
  CustomAgentNotFoundError,
  CustomAgentValidationError,
  createCustomAgentForUser,
  deleteCustomAgentForUser,
  listCustomAgentsForUser,
  updateCustomAgentForUser,
} from "@/modules/agents/custom-agents.server";
import { requireApiUser } from "@/modules/security/auth-session.server";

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
          if (body.action === "update" || typeof body.id === "string") {
            const agent = await updateCustomAgentForUser(user.id, body, sql);
            return Response.json({ ok: true, agent });
          }
          const agent = await createCustomAgentForUser(user, body, sql);
          return Response.json({ ok: true, agent }, { status: 201 });
        } catch (err) {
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
            { ok: false, error: err instanceof Error ? err.message : "Failed to save custom agent." },
            { status: 500 },
          );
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
          if (err instanceof CustomAgentForbiddenError) {
            return Response.json({ ok: false, error: err.message }, { status: 403 });
          }
          if (err instanceof CustomAgentNotFoundError) {
            return Response.json({ ok: false, error: err.message }, { status: 404 });
          }
          return Response.json({ ok: false, error: "Failed to delete custom agent." }, { status: 500 });
        }
      },
    },
  },
});
