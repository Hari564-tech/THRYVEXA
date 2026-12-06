import { createFileRoute } from "@tanstack/react-router";
import { ZodError } from "zod";
import { UnauthorizedError } from "@/lib/auth/verify.server";
import { getSql } from "@/lib/db";
import { ensureProjectUserProfile } from "@/modules/projects/projects.server";
import { requireApiUser } from "@/modules/security/auth-session.server";
import { checkRateLimit, clientKeyFromRequest, rateLimitResponse } from "@/modules/security/rate-limit.server";
import { redactSecrets } from "@/modules/security/redact";
import { getUserSettings, updateUserSettings } from "@/modules/settings/user-settings.server";

export const Route = createFileRoute("/api/settings")({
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
        const settings = await getUserSettings(user, sql);
        return Response.json({ ok: true, settings });
      },

      PUT: async ({ request }) => {
        let user;
        try {
          user = await requireApiUser(request);
        } catch (err) {
          if (err instanceof UnauthorizedError) {
            return Response.json({ ok: false, error: "Authentication required." }, { status: 401 });
          }
          return Response.json({ ok: false, error: "Authentication error." }, { status: 500 });
        }

        const rl = checkRateLimit(clientKeyFromRequest(request, user.id), {
          keyPrefix: "settings_put",
          limit: 30,
          windowMs: 60_000,
        });
        if (!rl.allowed) return rateLimitResponse(rl);

        const body = await request.json().catch(() => null);
        if (!body || typeof body !== "object") {
          return Response.json({ ok: false, error: "Invalid JSON settings payload." }, { status: 400 });
        }

        const sql = await getSql();
        try {
          const settings = await updateUserSettings(user, body, sql);
          return Response.json({ ok: true, settings });
        } catch (err) {
          if (err instanceof ZodError) {
            return Response.json(
              { ok: false, error: err.issues[0]?.message || "Invalid settings field." },
              { status: 400 },
            );
          }
          return Response.json(
            { ok: false, error: redactSecrets(err instanceof Error ? err.message : "Failed to save settings.") },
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

        const body = (await request.json().catch(() => null)) as { action?: "export_data" | "clear_history" } | null;
        const sql = await getSql();
        await ensureProjectUserProfile(sql, user);

        if (body?.action === "export_data") {
          const [settings, projects, runs] = await Promise.all([
            getUserSettings(user, sql),
            sql.query("select id, name, description, default_branch, created_at from ide_projects where owner_id = $1", [
              user.id,
            ]),
            sql.query(
              "select id, project_id, user_instruction, status, used_tokens, estimated_cost_usd, started_at from ide_agent_runs where owner_id = $1 order by started_at desc limit 100",
              [user.id],
            ),
          ]);
          return Response.json({
            ok: true,
            exportedAt: new Date().toISOString(),
            settings,
            projects,
            runs,
          });
        }

        if (body?.action === "clear_history") {
          await sql.query("delete from ide_agent_runs where owner_id = $1", [user.id]);
          await sql.query("delete from ide_conversations where owner_id = $1", [user.id]);
          return Response.json({ ok: true, cleared: true });
        }

        return Response.json({ ok: false, error: "Unsupported settings privacy action." }, { status: 400 });
      },
    },
  },
});
