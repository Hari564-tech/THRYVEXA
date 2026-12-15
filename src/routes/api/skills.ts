import { createFileRoute } from "@tanstack/react-router";
import { UnauthorizedError } from "@/lib/auth/verify.server";
import { getSql } from "@/lib/db";
import { requireApiUser } from "@/modules/security/auth-session.server";
import { PathSecurityError } from "@/modules/security/path-guard";
import { loadWorkspaceAgentsInstructions } from "@/modules/skills/agents-md.server";
import {
  SkillNotFoundError,
  SkillValidationError,
  getSkillRegistry,
} from "@/modules/skills/registry.server";
import { SkillCategorySchema, SkillToggleInputSchema } from "@/modules/skills/types";
import { resolveActiveWorkspaceRoot } from "@/modules/workspace/workspace-root.server";

export const Route = createFileRoute("/api/skills")({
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

        const url = new URL(request.url);
        const categoryParam = url.searchParams.get("category")?.trim();
        const enabledOnly = url.searchParams.get("enabledOnly") === "true";

        let category;
        if (categoryParam) {
          const parsedCategory = SkillCategorySchema.safeParse(categoryParam);
          if (!parsedCategory.success) {
            return Response.json({ ok: false, error: "Invalid skill category filter." }, { status: 400 });
          }
          category = parsedCategory.data;
        }

        const workspaceRoot = resolveActiveWorkspaceRoot();
        const sql = await getSql();
        const registry = getSkillRegistry({ workspaceRoot });
        const [skills, agentsMd] = await Promise.all([
          registry.listSkills({
            userId: user.id,
            sqlOverride: sql,
            category,
            enabledOnly,
          }),
          Promise.resolve(loadWorkspaceAgentsInstructions(workspaceRoot)),
        ]);

        return Response.json({
          ok: true,
          skills,
          stats: registry.getStats(),
          agentsMd: {
            workspaceRoot: agentsMd.workspaceRoot,
            files: agentsMd.files,
            buildCommands: agentsMd.buildCommands,
            conventions: agentsMd.conventions,
            prohibitedActions: agentsMd.prohibitedActions,
            loadedAt: agentsMd.loadedAt,
          },
        });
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
        if (!body || typeof body.action !== "string") {
          return Response.json(
            { ok: false, error: "Request body must include action ('reload' | 'toggle' | 'install')." },
            { status: 400 },
          );
        }

        const workspaceRoot = resolveActiveWorkspaceRoot();
        const sql = await getSql();
        const registry = getSkillRegistry({ workspaceRoot });

        try {
          if (body.action === "reload") {
            const skills = await registry.reloadSkills({
              userId: user.id,
              sqlOverride: sql,
              syncDb: true,
            });
            return Response.json({
              ok: true,
              skills,
              stats: registry.getStats(),
            });
          }

          if (body.action === "toggle") {
            const parsed = SkillToggleInputSchema.safeParse(body);
            if (!parsed.success) {
              return Response.json(
                { ok: false, error: parsed.error.issues[0]?.message || "Invalid skill toggle payload." },
                { status: 400 },
              );
            }
            const skill = await registry.toggleSkill(parsed.data.slug, parsed.data.enabled, {
              userId: user.id,
              sqlOverride: sql,
            });
            return Response.json({ ok: true, skill, stats: registry.getStats() });
          }

          if (body.action === "install") {
            const skill = await registry.installSkill(body, {
              userId: user.id,
              sqlOverride: sql,
            });
            return Response.json({ ok: true, skill, stats: registry.getStats() }, { status: 201 });
          }

          return Response.json(
            { ok: false, error: `Unsupported skills action "${body.action}".` },
            { status: 400 },
          );
        } catch (err) {
          if (err instanceof SkillNotFoundError) {
            return Response.json({ ok: false, error: err.message }, { status: 404 });
          }
          if (err instanceof SkillValidationError || err instanceof PathSecurityError) {
            return Response.json({ ok: false, error: err.message }, { status: 400 });
          }
          return Response.json(
            { ok: false, error: err instanceof Error ? err.message : "Failed to process skills request." },
            { status: 500 },
          );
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
        const parsed = SkillToggleInputSchema.safeParse(body);
        if (!parsed.success) {
          return Response.json(
            { ok: false, error: parsed.error.issues[0]?.message || "Invalid skill toggle payload." },
            { status: 400 },
          );
        }

        const workspaceRoot = resolveActiveWorkspaceRoot();
        const sql = await getSql();
        const registry = getSkillRegistry({ workspaceRoot });

        try {
          const skill = await registry.toggleSkill(parsed.data.slug, parsed.data.enabled, {
            userId: user.id,
            sqlOverride: sql,
          });
          return Response.json({ ok: true, skill, stats: registry.getStats() });
        } catch (err) {
          if (err instanceof SkillNotFoundError) {
            return Response.json({ ok: false, error: err.message }, { status: 404 });
          }
          return Response.json(
            { ok: false, error: err instanceof Error ? err.message : "Failed to toggle skill." },
            { status: 500 },
          );
        }
      },
    },
  },
});
