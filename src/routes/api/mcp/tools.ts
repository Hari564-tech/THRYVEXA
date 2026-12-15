import { createFileRoute } from "@tanstack/react-router";
import { UnauthorizedError } from "@/lib/auth/verify.server";
import { getSql } from "@/lib/db";
import {
  McpApprovalRequiredError,
  McpNotFoundError,
  McpSecurityError,
  McpTransportError,
  McpValidationError,
  callMcpTool,
  discoverAgentMcpTools,
  executeMcpTargetTool,
  inspectMcpServer,
  listMcpTools,
} from "@/modules/integrations/mcp-client.server";
import { getMcpServerWithSecrets } from "@/modules/integrations/mcp-store.server";
import { ensureProjectUserProfile } from "@/modules/projects/projects.server";
import {
  ApprovalConflictError,
  ApprovalDeniedError,
  ApprovalNotFoundError,
} from "@/modules/security/approvals.server";
import { requireApiUser } from "@/modules/security/auth-session.server";
import { redactSecrets } from "@/modules/security/redact";
import { recordRunnerAudit } from "@/modules/terminal/runner.server";

export const Route = createFileRoute("/api/mcp/tools")({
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
        const tools = await discoverAgentMcpTools(user.id, { sql });
        return Response.json({ ok: true, tools });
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
          action?: "list" | "call";
          serverId?: string;
          transport?: "stdio" | "sse" | "streamable_http";
          url?: string;
          command?: string;
          argsList?: string[];
          token?: string;
          toolName?: string;
          args?: Record<string, unknown>;
          approved?: boolean;
          approvalId?: string;
          allowLocalhost?: boolean;
        } | null;

        const serverId = body?.serverId?.trim() ?? "";
        const url = body?.url?.trim() ?? "";
        const command = body?.command?.trim() ?? "";
        if (!serverId && !url && !command) {
          return Response.json(
            { ok: false, error: "Provide serverId, MCP endpoint url, or stdio command." },
            { status: 400 },
          );
        }

        const sql = await getSql();
        await ensureProjectUserProfile(sql, user);

        try {
          if (serverId) {
            const resolved = await getMcpServerWithSecrets(serverId, user.id, sql);
            if (!resolved.config.enabled) {
              return Response.json({ ok: false, error: "MCP server is disabled." }, { status: 400 });
            }
            if (body?.action === "call") {
              const toolName = body.toolName?.trim() ?? "";
              if (!toolName) {
                return Response.json({ ok: false, error: "Tool name is required." }, { status: 400 });
              }
              const res = await executeMcpTargetTool({
                target: resolved.target,
                toolName,
                args: body.args,
                userId: user.id,
                approvalId: body.approvalId,
                sql,
              });
              await recordRunnerAudit(user.id, `mcp tools/call ${toolName}`, "approval_required", res.ok, sql);
              return Response.json(res, { status: res.ok ? 200 : 400 });
            }
            const res = await inspectMcpServer(resolved.target);
            await recordRunnerAudit(user.id, `mcp tools/list`, "read", res.ok, sql);
            return Response.json(res, { status: res.ok ? 200 : 400 });
          }

          if (body?.action === "call") {
            const toolName = body.toolName?.trim() ?? "";
            if (!toolName) {
              return Response.json({ ok: false, error: "Tool name is required." }, { status: 400 });
            }
            const res = await callMcpTool({
              transport: body.transport,
              url,
              command,
              argsList: body.argsList,
              token: body.token,
              toolName,
              args: body.args,
              approved: Boolean(body.approved),
              approvalId: body.approvalId,
              userId: user.id,
              allowLocalhost: Boolean(body.allowLocalhost),
              sql,
            });
            await recordRunnerAudit(user.id, `mcp tools/call ${toolName}`, "approval_required", res.ok, sql);
            return Response.json(res, { status: res.ok ? 200 : 400 });
          }

          const res = await listMcpTools({
            transport: body?.transport,
            url,
            command,
            args: body?.argsList,
            token: body?.token,
            allowLocalhost: Boolean(body?.allowLocalhost),
          });
          await recordRunnerAudit(user.id, `mcp tools/list`, "read", res.ok, sql);
          return Response.json(res, { status: res.ok ? 200 : 400 });
        } catch (err) {
          if (err instanceof McpValidationError) {
            return Response.json({ ok: false, error: redactSecrets(err.message) }, { status: 400 });
          }
          if (err instanceof McpSecurityError || err instanceof ApprovalDeniedError) {
            return Response.json({ ok: false, error: redactSecrets(err.message) }, { status: 403 });
          }
          if (err instanceof McpNotFoundError || err instanceof ApprovalNotFoundError) {
            return Response.json({ ok: false, error: redactSecrets(err.message) }, { status: 404 });
          }
          if (err instanceof McpApprovalRequiredError) {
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
          if (err instanceof McpTransportError) {
            return Response.json({ ok: false, error: redactSecrets(err.message) }, { status: 502 });
          }
          return Response.json(
            { ok: false, error: redactSecrets(err instanceof Error ? err.message : "MCP request failed.") },
            { status: 500 },
          );
        }
      },
    },
  },
});
