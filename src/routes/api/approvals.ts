import { createFileRoute } from "@tanstack/react-router";
import { UnauthorizedError } from "@/lib/auth/verify.server";
import { getSql } from "@/lib/db";
import {
  ApprovalConflictError,
  ApprovalNotFoundError,
  ApprovalValidationError,
  decideApprovalRequest,
  listApprovalRequests,
} from "@/modules/security/approvals.server";
import { ensureIdeUserProfile, requireApiUser } from "@/modules/security/auth-session.server";
import { redactSecrets } from "@/modules/security/redact";
import { ApprovalSourceSchema, ApprovalStatusSchema } from "@/modules/shared/contracts";

export const Route = createFileRoute("/api/approvals")({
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
        const statusParam = url.searchParams.get("status");
        const sourceParam = url.searchParams.get("source");
        const projectId = url.searchParams.get("projectId") ?? undefined;
        const runId = url.searchParams.get("runId") ?? undefined;
        const limitRaw = url.searchParams.get("limit");

        const statusParsed = statusParam ? ApprovalStatusSchema.safeParse(statusParam) : null;
        if (statusParsed && !statusParsed.success) {
          return Response.json({ ok: false, error: "Invalid status filter." }, { status: 400 });
        }
        const sourceParsed = sourceParam ? ApprovalSourceSchema.safeParse(sourceParam) : null;
        if (sourceParsed && !sourceParsed.success) {
          return Response.json({ ok: false, error: "Invalid source filter." }, { status: 400 });
        }

        try {
          const sql = await getSql();
          await ensureIdeUserProfile(sql, user);
          const approvals = await listApprovalRequests(
            user.id,
            {
              status: statusParsed?.success ? statusParsed.data : undefined,
              source: sourceParsed?.success ? sourceParsed.data : undefined,
              projectId,
              runId,
              limit: limitRaw ? Number(limitRaw) : undefined,
            },
            sql,
          );
          return Response.json({ ok: true, approvals });
        } catch (err) {
          return Response.json(
            { ok: false, error: redactSecrets(err instanceof Error ? err.message : "Failed to load approvals.") },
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

        const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
        if (!body || typeof body !== "object") {
          return Response.json({ ok: false, error: "Invalid JSON body." }, { status: 400 });
        }

        const id = typeof body.id === "string" ? body.id.trim() : "";
        const decision = body.decision;
        const note = typeof body.note === "string" ? body.note : undefined;

        if (!id || (decision !== "approved" && decision !== "denied")) {
          return Response.json(
            { ok: false, error: "Expected { id, decision: 'approved' | 'denied', note? }." },
            { status: 400 },
          );
        }

        try {
          const sql = await getSql();
          await ensureIdeUserProfile(sql, user);
          const approval = await decideApprovalRequest(
            { id, userId: user.id, decision, note },
            sql,
          );
          return Response.json({ ok: true, approval });
        } catch (err) {
          if (err instanceof ApprovalValidationError) {
            return Response.json({ ok: false, error: err.message }, { status: 400 });
          }
          if (err instanceof ApprovalNotFoundError) {
            return Response.json({ ok: false, error: err.message }, { status: 404 });
          }
          if (err instanceof ApprovalConflictError) {
            return Response.json({ ok: false, error: err.message }, { status: 409 });
          }
          return Response.json(
            { ok: false, error: redactSecrets(err instanceof Error ? err.message : "Failed to record decision.") },
            { status: 500 },
          );
        }
      },
    },
  },
});
