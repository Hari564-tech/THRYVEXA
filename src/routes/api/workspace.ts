import { createFileRoute } from "@tanstack/react-router";
import { UnauthorizedError } from "@/lib/auth/verify.server";
import { requireApiUser, resolveRequestUser } from "@/modules/security/auth-session.server";

const MAX_BODY = 1_400_000;

export const Route = createFileRoute("/api/workspace")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const user = await resolveRequestUser(request);
          if (!user) {
            return Response.json({
              ok: true,
              authenticated: false,
              snapshot: null,
              tokens: 0,
            });
          }
          const { loadUserWorkspaceSnapshot, getUserUsageTokens } = await import("@/modules/workspace/snapshot.server");
          const snapshot = await loadUserWorkspaceSnapshot(user.id);
          const tokens = await getUserUsageTokens(user.id);
          return Response.json({ ok: true, authenticated: true, snapshot, tokens });
        } catch (err) {
          console.error("[workspace] read failed", err);
          return Response.json({ error: "The workspace could not be read." }, { status: 500 });
        }
      },
      PUT: async ({ request }) => {
        let userId: string;
        try {
          const user = await requireApiUser(request);
          userId = user.id;
        } catch (err) {
          if (err instanceof UnauthorizedError) {
            return Response.json(
              { ok: false, error: "Sign in required to persist workspace state." },
              { status: 401 },
            );
          }
          return Response.json({ error: "Authentication failed." }, { status: 500 });
        }

        let raw = "";
        try {
          raw = await request.text();
        } catch {
          return Response.json({ error: "Invalid workspace." }, { status: 400 });
        }
        if (raw.length > MAX_BODY) {
          return Response.json({ error: "That workspace is too large to store." }, { status: 413 });
        }
        let body: unknown;
        try {
          body = JSON.parse(raw) as unknown;
        } catch {
          return Response.json({ error: "Invalid workspace." }, { status: 400 });
        }
        try {
          const { saveUserWorkspaceSnapshot } = await import("@/modules/workspace/snapshot.server");
          const snapshot = await saveUserWorkspaceSnapshot(userId, body);
          return Response.json({
            ok: true,
            revision: snapshot.revision,
            updatedAt: snapshot.updatedAt,
          });
        } catch (err) {
          const message = err instanceof Error ? err.message : "The workspace could not be saved.";
          const status = message.includes("not an object") ? 400 : 500;
          if (status === 500) console.error("[workspace] write failed", err);
          return Response.json({ error: message.slice(0, 180) }, { status });
        }
      },
    },
  },
});
