import { createFileRoute } from "@tanstack/react-router";
import { UnauthorizedError } from "@/lib/auth/verify.server";
import { getSql } from "@/lib/db";
import { BrowserQaInputError, BrowserQaSecurityError } from "@/modules/browser-tools/qa.server";
import { evaluateDeploymentReadiness, probeDeploymentHealth } from "@/modules/deploy/readiness.server";
import { ensureProjectUserProfile } from "@/modules/projects/projects.server";
import { requireApiUser } from "@/modules/security/auth-session.server";
import { recordRunnerAudit } from "@/modules/terminal/runner.server";
import { resolveActiveWorkspaceRoot } from "@/modules/workspace/workspace-root.server";

export const Route = createFileRoute("/api/deploy/readiness")({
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

        const report = evaluateDeploymentReadiness(resolveActiveWorkspaceRoot());
        return Response.json(report);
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
          action?: "health_probe" | "prepare_publish";
          url?: string;
          approved?: boolean;
        } | null;

        const sql = await getSql();
        await ensureProjectUserProfile(sql, user);

        if (body?.action === "health_probe") {
          const target = body.url?.trim() || new URL(request.url).origin;
          try {
            const probe = await probeDeploymentHealth(target);
            await recordRunnerAudit(user.id, `deploy health_probe`, "read", probe.ok, sql);
            return Response.json(probe, { status: probe.ok ? 200 : 502 });
          } catch (err) {
            if (err instanceof BrowserQaSecurityError) {
              return Response.json({ ok: false, error: err.message }, { status: 403 });
            }
            if (err instanceof BrowserQaInputError) {
              return Response.json({ ok: false, error: err.message }, { status: 400 });
            }
            return Response.json(
              { ok: false, error: err instanceof Error ? err.message : "Health probe failed." },
              { status: 500 },
            );
          }
        }

        if (body?.action === "prepare_publish") {
          if (!body.approved) {
            return Response.json(
              {
                ok: false,
                requiresApproval: true,
                error: "Preparing or publishing a production Cloudflare deployment requires explicit human approval.",
              },
              { status: 409 },
            );
          }

          const report = evaluateDeploymentReadiness(resolveActiveWorkspaceRoot());
          if (!report.ok || !report.buildArtifactsReady) {
            return Response.json(
              {
                ok: false,
                report,
                error:
                  report.secretFindings.length > 0
                    ? `Blocked by secret leak findings: ${report.secretFindings.join(", ")}`
                    : "Run `npm run build` and resolve failing readiness checks before publishing.",
              },
              { status: 412 },
            );
          }

          await recordRunnerAudit(user.id, "deploy prepare_publish", "approval_required", true, sql);
          return Response.json({
            ok: true,
            report,
            cloudflareCommand: "npx wrangler pages deploy .vercel/output/static --project-name=nexus-ide",
            requiresCredentials: !process.env.CLOUDFLARE_API_TOKEN,
            message: process.env.CLOUDFLARE_API_TOKEN
              ? "Cloudflare token present and release gates passed."
              : "All preflight checks passed (₹0 Cloudflare Free + Supabase RLS). Provide Cloudflare authorization/API token to execute live publish.",
          });
        }

        return Response.json({ ok: false, error: "Unsupported deploy readiness action." }, { status: 400 });
      },
    },
  },
});
