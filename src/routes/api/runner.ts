import { createFileRoute } from "@tanstack/react-router";
import { UnauthorizedError } from "@/lib/auth/verify.server";
import { ensureProjectUserProfile } from "@/modules/projects/projects.server";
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
  runRestrictedCommand,
} from "@/modules/terminal/runner.server";
import { resolveActiveWorkspaceRoot } from "@/modules/workspace/workspace-root.server";
import { getSql } from "@/lib/db";

const SSE_HEADERS = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-cache, no-transform",
  Connection: "keep-alive",
  "X-Accel-Buffering": "no",
};

export const Route = createFileRoute("/api/runner")({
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
          command?: string;
          cwd?: string;
          approved?: boolean;
          stream?: boolean;
          timeoutMs?: number;
        } | null;

        const rl = await enforceUserAndIpRateLimit(request, user.id, {
          keyPrefix: "runner_exec",
          limit: 30,
          windowMs: 60_000,
        });
        if (!rl.allowed) return rateLimitResponse(rl, "Runner rate limit exceeded.");

        const command = body?.command?.trim() ?? "";
        if (!command) {
          return Response.json({ ok: false, error: "Command cannot be empty." }, { status: 400 });
        }

        const sql = await getSql();
        await ensureProjectUserProfile(sql, user);

        const wantsStream =
          body?.stream === true || request.headers.get("accept")?.includes("text/event-stream");

        const activeRoot = resolveActiveWorkspaceRoot();

        if (!wantsStream) {
          try {
            const result = await runRestrictedCommand({
              workspaceRoot: activeRoot,
              command,
              relativeCwd: body?.cwd,
              approved: Boolean(body?.approved),
              timeoutMs: body?.timeoutMs,
              signal: request.signal,
            });
            await recordRunnerAudit(user.id, command, result.tier, result.ok, sql);
            return Response.json(result);
          } catch (err) {
            if (err instanceof CommandBlockedError) {
              await recordRunnerAudit(user.id, command, "blocked", false, sql);
              return Response.json(
                { ok: false, tier: "blocked", error: err.message },
                { status: 403 },
              );
            }
            if (err instanceof CommandApprovalRequiredError) {
              return Response.json(
                {
                  ok: false,
                  requiresApproval: true,
                  tier: "approval_required",
                  error: err.message,
                },
                { status: 409 },
              );
            }
            if (err instanceof PathSecurityError) {
              return Response.json({ ok: false, error: err.message }, { status: 403 });
            }
            return Response.json(
              { ok: false, error: redactSecrets(err instanceof Error ? err.message : "Runner error.") },
              { status: 500 },
            );
          }
        }

        const encoder = new TextEncoder();
        const stream = new ReadableStream({
          async start(controller) {
            let closed = false;
            const send = (obj: unknown) => {
              if (!closed) controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`));
            };
            try {
              const result = await runRestrictedCommand({
                workspaceRoot: activeRoot,
                command,
                relativeCwd: body?.cwd,
                approved: Boolean(body?.approved),
                timeoutMs: body?.timeoutMs,
                signal: request.signal,
                onChunk: (channel, text) => send({ type: "chunk", channel, text }),
              });
              await recordRunnerAudit(user.id, command, result.tier, result.ok, sql);
              send({ type: "exit", result });
            } catch (err) {
              const tier =
                err instanceof CommandBlockedError
                  ? "blocked"
                  : err instanceof CommandApprovalRequiredError
                    ? "approval_required"
                    : "error";
              send({
                type: "error",
                tier,
                requiresApproval: err instanceof CommandApprovalRequiredError,
                error: redactSecrets(err instanceof Error ? err.message : "Command failed."),
              });
            } finally {
              closed = true;
              controller.close();
            }
          },
        });

        return new Response(stream, { headers: SSE_HEADERS });
      },
    },
  },
});
