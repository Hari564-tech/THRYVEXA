import { createFileRoute } from "@tanstack/react-router";
import { UnauthorizedError } from "@/lib/auth/verify.server";
import { getSql } from "@/lib/db";
import { ensureProjectUserProfile } from "@/modules/projects/projects.server";
import { requireApiUser } from "@/modules/security/auth-session.server";
import { redactSecrets } from "@/modules/security/redact";
import {
  BrowserQaEnvironmentError,
  BrowserQaInputError,
  BrowserQaSecurityError,
  getBrowserQaCapabilities,
  runBrowserQa,
} from "@/modules/browser-tools/qa.server";
import { recordRunnerAudit } from "@/modules/terminal/runner.server";

export const Route = createFileRoute("/api/browser-qa")({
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
        const caps = await getBrowserQaCapabilities();
        return Response.json({ ok: true, ...caps });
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
          url?: string;
          srcDoc?: string;
          timeoutMs?: number;
          captureScreenshots?: boolean;
          checkViewports?: boolean;
        } | null;

        const sql = await getSql();
        await ensureProjectUserProfile(sql, user);
        const originHint = new URL(request.url).origin;

        try {
          const report = await runBrowserQa({
            url: body?.url,
            srcDoc: body?.srcDoc,
            originHint,
            timeoutMs: body?.timeoutMs,
            captureScreenshots: body?.captureScreenshots,
            checkViewports: body?.checkViewports,
          });
          await recordRunnerAudit(user.id, `browser-qa ${report.target}`, "allow", report.passed, sql);
          return Response.json(report);
        } catch (err) {
          if (err instanceof BrowserQaSecurityError) {
            await recordRunnerAudit(user.id, `browser-qa blocked`, "blocked", false, sql);
            return Response.json({ ok: false, error: err.message }, { status: 403 });
          }
          if (err instanceof BrowserQaInputError) {
            return Response.json({ ok: false, error: err.message }, { status: 400 });
          }
          if (err instanceof BrowserQaEnvironmentError) {
            return Response.json({ ok: false, code: err.code, error: err.message }, { status: 503 });
          }
          return Response.json(
            { ok: false, error: redactSecrets(err instanceof Error ? err.message : "Browser QA execution failed.") },
            { status: 500 },
          );
        }
      },
    },
  },
});
