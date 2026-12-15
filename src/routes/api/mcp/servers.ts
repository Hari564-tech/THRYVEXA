import { createFileRoute } from "@tanstack/react-router";
import { UnauthorizedError } from "@/lib/auth/verify.server";
import { getSql } from "@/lib/db";
import {
  executeMcpTargetTool,
  getMcpPrompt,
  getMcpServerLogs,
  inspectMcpServer,
  McpApprovalRequiredError,
  McpNotFoundError,
  McpSecurityError,
  McpTransportError,
  McpValidationError,
  readMcpResource,
} from "@/modules/integrations/mcp-client.server";
import {
  createMcpServer,
  deleteMcpServer,
  getMcpServer,
  getMcpServerWithSecrets,
  listMcpServers,
  updateMcpServer,
  updateMcpServerStatus,
} from "@/modules/integrations/mcp-store.server";
import { ensureProjectUserProfile } from "@/modules/projects/projects.server";
import {
  ApprovalConflictError,
  ApprovalDeniedError,
  ApprovalNotFoundError,
} from "@/modules/security/approvals.server";
import { requireApiUser } from "@/modules/security/auth-session.server";
import { redactSecrets } from "@/modules/security/redact";
import { recordRunnerAudit } from "@/modules/terminal/runner.server";

function mapMcpError(err: unknown): Response {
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

export const Route = createFileRoute("/api/mcp/servers")({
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
        const url = new URL(request.url);
        const id = url.searchParams.get("id")?.trim() ?? "";
        const action = url.searchParams.get("action")?.trim() ?? "";

        try {
          if (!id) {
            const servers = await listMcpServers(user.id, sql);
            return Response.json({ ok: true, servers });
          }

          if (action === "logs") {
            const srv = await getMcpServer(id, user.id, sql);
            if (!srv) {
              return Response.json({ ok: false, error: "MCP server not found." }, { status: 404 });
            }
            return Response.json({ ok: true, serverId: id, logs: getMcpServerLogs(user.id, id) });
          }

          if (action === "inspect") {
            const resolved = await getMcpServerWithSecrets(id, user.id, sql);
            const result = await inspectMcpServer(resolved.target);
            await updateMcpServerStatus(
              id,
              user.id,
              result.ok ? "connected" : "error",
              result.ok ? null : (result.error ?? "Inspection failed."),
              sql,
            );
            const server = await getMcpServer(id, user.id, sql);
            return Response.json({ ...result, server }, { status: result.ok ? 200 : 502 });
          }

          const server = await getMcpServer(id, user.id, sql);
          if (!server) {
            return Response.json({ ok: false, error: "MCP server not found." }, { status: 404 });
          }
          return Response.json({ ok: true, server });
        } catch (err) {
          return mapMcpError(err);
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

        const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
        if (!body || typeof body !== "object") {
          return Response.json({ ok: false, error: "Invalid JSON request body." }, { status: 400 });
        }

        const sql = await getSql();
        await ensureProjectUserProfile(sql, user);
        const action = typeof body.action === "string" ? body.action.trim() : "create";
        const serverId =
          typeof body.serverId === "string"
            ? body.serverId.trim()
            : typeof body.id === "string"
              ? body.id.trim()
              : "";

        try {
          if (action === "inspect" || action === "connect") {
            if (!serverId) {
              return Response.json({ ok: false, error: "serverId is required." }, { status: 400 });
            }
            const resolved = await getMcpServerWithSecrets(serverId, user.id, sql);
            if (!resolved.config.enabled) {
              return Response.json({ ok: false, error: "MCP server is disabled." }, { status: 400 });
            }
            const result = await inspectMcpServer(resolved.target);
            await updateMcpServerStatus(
              serverId,
              user.id,
              result.ok ? "connected" : "error",
              result.ok ? null : (result.error ?? "Connection failed."),
              sql,
            );
            await recordRunnerAudit(user.id, `mcp inspect ${resolved.config.name}`, "read", result.ok, sql);
            const server = await getMcpServer(serverId, user.id, sql);
            return Response.json({ ...result, server }, { status: result.ok ? 200 : 400 });
          }

          if (action === "call") {
            if (!serverId) {
              return Response.json({ ok: false, error: "serverId is required." }, { status: 400 });
            }
            const toolName = typeof body.toolName === "string" ? body.toolName.trim() : "";
            if (!toolName) {
              return Response.json({ ok: false, error: "toolName is required." }, { status: 400 });
            }
            const resolved = await getMcpServerWithSecrets(serverId, user.id, sql);
            if (!resolved.config.enabled) {
              return Response.json({ ok: false, error: "MCP server is disabled." }, { status: 400 });
            }
            const result = await executeMcpTargetTool({
              target: resolved.target,
              toolName,
              args:
                body.args && typeof body.args === "object" && !Array.isArray(body.args)
                  ? (body.args as Record<string, unknown>)
                  : {},
              userId: user.id,
              projectId: typeof body.projectId === "string" ? body.projectId : null,
              runId: typeof body.runId === "string" ? body.runId : null,
              approvalId: typeof body.approvalId === "string" ? body.approvalId : null,
              sql,
            });
            await recordRunnerAudit(
              user.id,
              `mcp tools/call ${resolved.config.name}:${toolName}`,
              "approval_required",
              result.ok,
              sql,
            );
            return Response.json(result, { status: result.ok ? 200 : 400 });
          }

          if (action === "read_resource") {
            if (!serverId) {
              return Response.json({ ok: false, error: "serverId is required." }, { status: 400 });
            }
            const uri = typeof body.uri === "string" ? body.uri.trim() : "";
            if (!uri) {
              return Response.json({ ok: false, error: "Resource uri is required." }, { status: 400 });
            }
            const resolved = await getMcpServerWithSecrets(serverId, user.id, sql);
            if (!resolved.config.enabled) {
              return Response.json({ ok: false, error: "MCP server is disabled." }, { status: 400 });
            }
            const result = await readMcpResource(resolved.target, uri);
            return Response.json(result, { status: result.ok ? 200 : 400 });
          }

          if (action === "get_prompt") {
            if (!serverId) {
              return Response.json({ ok: false, error: "serverId is required." }, { status: 400 });
            }
            const name = typeof body.name === "string" ? body.name.trim() : "";
            if (!name) {
              return Response.json({ ok: false, error: "Prompt name is required." }, { status: 400 });
            }
            const resolved = await getMcpServerWithSecrets(serverId, user.id, sql);
            if (!resolved.config.enabled) {
              return Response.json({ ok: false, error: "MCP server is disabled." }, { status: 400 });
            }
            const promptArgs =
              body.arguments && typeof body.arguments === "object" && !Array.isArray(body.arguments)
                ? Object.fromEntries(
                    Object.entries(body.arguments as Record<string, unknown>).map(([k, v]) => [k, String(v ?? "")]),
                  )
                : undefined;
            const result = await getMcpPrompt(resolved.target, name, promptArgs);
            return Response.json(result, { status: result.ok ? 200 : 400 });
          }

          if (action === "logs") {
            if (!serverId) {
              return Response.json({ ok: false, error: "serverId is required." }, { status: 400 });
            }
            const srv = await getMcpServer(serverId, user.id, sql);
            if (!srv) {
              return Response.json({ ok: false, error: "MCP server not found." }, { status: 404 });
            }
            return Response.json({ ok: true, serverId, logs: getMcpServerLogs(user.id, serverId) });
          }

          // Create new MCP server
          const server = await createMcpServer(user.id, body, sql);
          return Response.json({ ok: true, server }, { status: 201 });
        } catch (err) {
          return mapMcpError(err);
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
        if (!body || typeof body !== "object") {
          return Response.json({ ok: false, error: "Invalid JSON request body." }, { status: 400 });
        }

        const id =
          typeof body.id === "string"
            ? body.id.trim()
            : typeof body.serverId === "string"
              ? body.serverId.trim()
              : "";
        if (!id) {
          return Response.json({ ok: false, error: "MCP server id is required." }, { status: 400 });
        }

        const sql = await getSql();
        await ensureProjectUserProfile(sql, user);

        try {
          const server = await updateMcpServer(id, user.id, body, sql);
          return Response.json({ ok: true, server });
        } catch (err) {
          return mapMcpError(err);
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

        const url = new URL(request.url);
        let id = url.searchParams.get("id")?.trim() ?? "";
        if (!id) {
          const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
          if (body && typeof body.id === "string") id = body.id.trim();
        }
        if (!id) {
          return Response.json({ ok: false, error: "MCP server id is required." }, { status: 400 });
        }

        const sql = await getSql();
        await ensureProjectUserProfile(sql, user);

        try {
          const deleted = await deleteMcpServer(id, user.id, sql);
          return Response.json(deleted);
        } catch (err) {
          return mapMcpError(err);
        }
      },
    },
  },
});
