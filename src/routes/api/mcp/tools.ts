import { createFileRoute } from "@tanstack/react-router";
import { UnauthorizedError } from "@/lib/auth/verify.server";
import { getSql } from "@/lib/db";
import {
  McpApprovalRequiredError,
  McpSecurityError,
  callMcpTool,
  listMcpTools,
} from "@/modules/integrations/mcp-client.server";
import { ensureProjectUserProfile } from "@/modules/projects/projects.server";
import { requireApiUser } from "@/modules/security/auth-session.server";
import { recordRunnerAudit } from "@/modules/terminal/runner.server";

export const Route = createFileRoute("/api/mcp/tools")({
  server: {
    handlers: {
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
          action?: "list" | "call";
          url?: string;
          token?: string;
          toolName?: string;
          args?: Record<string, unknown>;
          approved?: boolean;
          allowLocalhost?: boolean;
        } | null;

        const url = body?.url?.trim() ?? "";
        if (!url) {
          return Response.json({ ok: false, error: "MCP endpoint URL is required." }, { status: 400 });
        }

        const sql = await getSql();
        await ensureProjectUserProfile(sql, user);

        try {
          if (body?.action === "call") {
            const toolName = body.toolName?.trim() ?? "";
            if (!toolName) {
              return Response.json({ ok: false, error: "Tool name is required." }, { status: 400 });
            }
            const res = await callMcpTool({
              url,
              token: body.token,
              toolName,
              args: body.args,
              approved: Boolean(body.approved),
              allowLocalhost: Boolean(body.allowLocalhost),
            });
            await recordRunnerAudit(user.id, `mcp tools/call ${toolName}`, "approval_required", res.ok, sql);
            return Response.json(res, { status: res.ok ? 200 : 400 });
          }

          const res = await listMcpTools({
            url,
            token: body?.token,
            allowLocalhost: Boolean(body?.allowLocalhost),
          });
          await recordRunnerAudit(user.id, `mcp tools/list`, "read", res.ok, sql);
          return Response.json(res, { status: res.ok ? 200 : 400 });
        } catch (err) {
          if (err instanceof McpSecurityError) {
            return Response.json({ ok: false, error: err.message }, { status: 403 });
          }
          if (err instanceof McpApprovalRequiredError) {
            return Response.json({ ok: false, requiresApproval: true, error: err.message }, { status: 409 });
          }
          return Response.json(
            { ok: false, error: err instanceof Error ? err.message : "MCP request failed." },
            { status: 500 },
          );
        }
      },
    },
  },
});
