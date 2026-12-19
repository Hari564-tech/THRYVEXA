import { createFileRoute } from "@tanstack/react-router";
import { UnauthorizedError } from "@/lib/auth/verify.server";
import { getSql } from "@/lib/db";
import { ensureProjectUserProfile } from "@/modules/projects/projects.server";
import {
  ApprovalConflictError,
  ApprovalDeniedError,
  ApprovalNotFoundError,
} from "@/modules/security/approvals.server";
import { requireApiUser } from "@/modules/security/auth-session.server";
import { PathSecurityError } from "@/modules/security/path-guard";
import {
  enforceUserAndIpRateLimit,
  rateLimitResponse,
} from "@/modules/security/rate-limit.server";
import { redactSecrets } from "@/modules/security/redact";
import {
  CommandApprovalRequiredError,
  CommandBlockedError,
  recordRunnerAudit,
} from "@/modules/terminal/runner.server";
import {
  clearTabOutput,
  closeTab,
  createTab,
  executeTabCommand,
  listTabs,
  readOutput,
  TerminalApprovalRequiredError,
  TerminalForbiddenError,
  TerminalSessionNotFoundError,
  writeInput,
} from "@/modules/terminal/session-manager.server";
import { resolveActiveWorkspaceRoot } from "@/modules/workspace/workspace-root.server";

function mapTerminalError(err: unknown): Response {
  if (err instanceof TerminalApprovalRequiredError || err instanceof CommandApprovalRequiredError) {
    return Response.json(
      {
        ok: false,
        requiresApproval: true,
        tier: "approval_required",
        approvalId: err instanceof TerminalApprovalRequiredError ? err.approvalId : err.approvalId,
        artifactHash: err instanceof TerminalApprovalRequiredError ? err.artifactHash : err.artifactHash,
        authorityLevel: err instanceof TerminalApprovalRequiredError ? err.authorityLevel : 3,
        error: redactSecrets(err.message),
      },
      { status: 409 },
    );
  }
  if (err instanceof ApprovalConflictError) {
    return Response.json({ ok: false, error: redactSecrets(err.message) }, { status: 409 });
  }
  if (
    err instanceof CommandBlockedError ||
    err instanceof PathSecurityError ||
    err instanceof TerminalForbiddenError ||
    err instanceof ApprovalDeniedError
  ) {
    return Response.json({ ok: false, tier: "blocked", error: redactSecrets(err.message) }, { status: 403 });
  }
  if (err instanceof TerminalSessionNotFoundError || err instanceof ApprovalNotFoundError) {
    return Response.json({ ok: false, error: redactSecrets(err.message) }, { status: 404 });
  }
  return Response.json(
    { ok: false, error: redactSecrets(err instanceof Error ? err.message : "Terminal request failed.") },
    { status: 500 },
  );
}

export const Route = createFileRoute("/api/terminal")({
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
        const tabId = (url.searchParams.get("tabId") ?? url.searchParams.get("id") ?? "").trim();
        const limitParam = url.searchParams.get("limit");
        const limit = limitParam ? Number(limitParam) : undefined;

        try {
          if (tabId) {
            const output = readOutput(tabId, user.id, { limit });
            return Response.json({ ok: true, ...output });
          }
          const tabs = listTabs(user.id);
          return Response.json({ ok: true, tabs });
        } catch (err) {
          return mapTerminalError(err);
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

        const rl = await enforceUserAndIpRateLimit(request, user.id, {
          keyPrefix: "terminal_session",
          limit: 120,
          windowMs: 60_000,
        });
        if (!rl.allowed) return rateLimitResponse(rl, "Terminal rate limit exceeded.");

        const body = (await request.json().catch(() => null)) as {
          action?: "create" | "write" | "stdin" | "exec" | "execute" | "clear" | "close";
          tabId?: string;
          id?: string;
          projectId?: string | null;
          title?: string;
          cwd?: string;
          relativeCwd?: string;
          spawnShell?: boolean;
          input?: string;
          command?: string;
          approvalId?: string | null;
          timeoutMs?: number;
        } | null;

        if (!body || typeof body !== "object") {
          return Response.json({ ok: false, error: "Invalid JSON body." }, { status: 400 });
        }

        const sql = await getSql();
        await ensureProjectUserProfile(sql, user);

        const action = body.action ?? (body.command ? "exec" : body.input !== undefined ? "write" : "create");
        const tabId = (body.tabId ?? body.id ?? "").trim();
        const workspaceRoot = resolveActiveWorkspaceRoot();

        try {
          if (action === "create") {
            const tab = createTab({
              userId: user.id,
              projectId: body.projectId ?? null,
              workspaceRoot,
              title: body.title,
              relativeCwd: body.relativeCwd ?? body.cwd,
              spawnShell: body.spawnShell,
            });
            return Response.json({ ok: true, tab }, { status: 201 });
          }

          if (!tabId) {
            return Response.json({ ok: false, error: "tabId is required." }, { status: 400 });
          }

          if (action === "write" || action === "stdin") {
            const res = await writeInput({
              tabId,
              userId: user.id,
              input: body.input ?? "",
              approvalId: body.approvalId ?? null,
              sqlOverride: sql,
            });
            if (res.blocked) {
              await recordRunnerAudit(user.id, `terminal stdin blocked`, "blocked", false, sql);
              return Response.json(res, { status: 403 });
            }
            if (res.requiresApproval) {
              return Response.json(res, { status: 409 });
            }
            const output = readOutput(tabId, user.id);
            return Response.json({ ...res, ...output });
          }

          if (action === "exec" || action === "execute") {
            const command = body.command?.trim() ?? "";
            if (!command) {
              return Response.json({ ok: false, error: "command is required." }, { status: 400 });
            }
            const execRes = await executeTabCommand({
              tabId,
              userId: user.id,
              command,
              approvalId: body.approvalId ?? null,
              timeoutMs: body.timeoutMs,
              sqlOverride: sql,
            });
            if (execRes.requiresApproval) {
              return Response.json(
                {
                  ok: false,
                  requiresApproval: true,
                  tier: "approval_required",
                  approvalId: execRes.approvalId,
                  artifactHash: execRes.artifactHash,
                  authorityLevel: execRes.authorityLevel ?? 3,
                  error: redactSecrets(execRes.error ?? "Approval required."),
                },
                { status: 409 },
              );
            }
            await recordRunnerAudit(user.id, command, execRes.result.tier, execRes.ok, sql);
            const output = readOutput(tabId, user.id);
            return Response.json({
              ok: execRes.ok,
              tab: execRes.tab,
              result: execRes.result,
              lines: output.lines,
              text: output.text,
            });
          }

          if (action === "clear") {
            const tab = clearTabOutput(tabId, user.id);
            return Response.json({ ok: true, tab, lines: [], text: "" });
          }

          if (action === "close") {
            const closed = closeTab(tabId, user.id);
            return Response.json(closed);
          }

          return Response.json({ ok: false, error: "Unsupported terminal action." }, { status: 400 });
        } catch (err) {
          return mapTerminalError(err);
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
        let tabId = (url.searchParams.get("tabId") ?? url.searchParams.get("id") ?? "").trim();
        if (!tabId) {
          const body = (await request.json().catch(() => null)) as { tabId?: string; id?: string } | null;
          tabId = (body?.tabId ?? body?.id ?? "").trim();
        }
        if (!tabId) {
          return Response.json({ ok: false, error: "tabId is required." }, { status: 400 });
        }

        try {
          const closed = closeTab(tabId, user.id);
          return Response.json(closed);
        } catch (err) {
          return mapTerminalError(err);
        }
      },
    },
  },
});
