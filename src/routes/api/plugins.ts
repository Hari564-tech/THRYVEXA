import { createFileRoute } from "@tanstack/react-router";
import { UnauthorizedError } from "@/lib/auth/verify.server";
import { getSql } from "@/lib/db";
import { getConnectorCredentialsForPlugin } from "@/modules/connectors/connectors.server";
import {
  executePluginTool,
  listPluginAdapters,
  listPluginAgentTools,
  verifyPluginConnection,
} from "@/modules/plugins/registry.server";
import {
  PluginApprovalRequiredError,
  PluginNotFoundError,
  PluginTimeoutError,
  PluginValidationError,
} from "@/modules/plugins/sandbox.server";
import { ensureProjectUserProfile } from "@/modules/projects/projects.server";
import {
  ApprovalConflictError,
  ApprovalDeniedError,
  ApprovalNotFoundError,
} from "@/modules/security/approvals.server";
import { requireApiUser } from "@/modules/security/auth-session.server";
import { redactSecrets } from "@/modules/security/redact";
import { recordRunnerAudit } from "@/modules/terminal/runner.server";

export const Route = createFileRoute("/api/plugins")({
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

        const adapters = listPluginAdapters();
        const plugins = await Promise.all(
          adapters.map(async (adapter) => {
            const conn = await getConnectorCredentialsForPlugin(sql, user.id, adapter.id);
            return {
              ...adapter,
              connected: conn.connected,
              connectorId: conn.connectorId,
              authMethod: conn.authMethod,
              accountLabel: conn.accountLabel,
            };
          }),
        );

        return Response.json({
          ok: true,
          plugins,
          tools: listPluginAgentTools(),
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
        if (!body || typeof body !== "object") {
          return Response.json({ ok: false, error: "Invalid JSON body." }, { status: 400 });
        }

        const action = typeof body.action === "string" ? body.action.trim() : "execute";
        const pluginId = typeof body.pluginId === "string" ? body.pluginId.trim() : "";
        if (!pluginId) {
          return Response.json({ ok: false, error: "pluginId is required." }, { status: 400 });
        }

        const sql = await getSql();
        await ensureProjectUserProfile(sql, user);

        try {
          if (action === "verify") {
            const verification = await verifyPluginConnection({
              pluginId,
              userId: user.id,
              sql,
            });
            await recordRunnerAudit(user.id, `plugin verify ${pluginId}`, "read", verification.ok, sql);
            return Response.json(verification, { status: verification.ok ? 200 : 400 });
          }

          if (action === "execute") {
            const toolName = typeof body.toolName === "string" ? body.toolName.trim() : "";
            if (!toolName) {
              return Response.json({ ok: false, error: "toolName is required." }, { status: 400 });
            }

            const result = await executePluginTool({
              pluginId,
              toolName,
              userId: user.id,
              args: body.args ?? {},
              projectId: typeof body.projectId === "string" ? body.projectId : null,
              runId: typeof body.runId === "string" ? body.runId : null,
              approvalId: typeof body.approvalId === "string" ? body.approvalId : null,
              sql,
            });

            if (result.requiresApproval) {
              return Response.json(result, { status: 409 });
            }

            await recordRunnerAudit(
              user.id,
              `plugin ${pluginId}.${toolName}`,
              "approval_required",
              result.ok,
              sql,
            );
            return Response.json(result, { status: result.ok ? 200 : 400 });
          }

          return Response.json({ ok: false, error: "Unknown plugin action." }, { status: 400 });
        } catch (err) {
          if (err instanceof PluginValidationError) {
            return Response.json({ ok: false, error: redactSecrets(err.message) }, { status: 400 });
          }
          if (err instanceof ApprovalDeniedError) {
            return Response.json({ ok: false, error: redactSecrets(err.message) }, { status: 403 });
          }
          if (err instanceof PluginNotFoundError || err instanceof ApprovalNotFoundError) {
            return Response.json({ ok: false, error: redactSecrets(err.message) }, { status: 404 });
          }
          if (err instanceof PluginApprovalRequiredError) {
            return Response.json(
              {
                ok: false,
                requiresApproval: true,
                approvalId: err.approvalId,
                artifactHash: err.artifactHash,
                error: redactSecrets(err.message),
              },
              { status: 409 },
            );
          }
          if (err instanceof ApprovalConflictError) {
            return Response.json({ ok: false, error: redactSecrets(err.message) }, { status: 409 });
          }
          if (err instanceof PluginTimeoutError) {
            return Response.json({ ok: false, error: redactSecrets(err.message) }, { status: 504 });
          }
          return Response.json(
            { ok: false, error: redactSecrets(err instanceof Error ? err.message : "Plugin execution failed.") },
            { status: 500 },
          );
        }
      },
    },
  },
});
