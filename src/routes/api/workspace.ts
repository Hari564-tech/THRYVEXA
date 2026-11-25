import { createFileRoute } from "@tanstack/react-router";

const MAX_BODY = 1_400_000;

export const Route = createFileRoute("/api/workspace")({
  server: {
    handlers: {
      GET: async () => {
        try {
          const { loadWorkspace, usageTokens } = await import("@/lib/workspace.server");
          const snapshot = await loadWorkspace();
          const tokens = await usageTokens();
          return Response.json({ ok: true, snapshot, tokens });
        } catch (err) {
          console.error("[workspace] read failed", err);
          return Response.json({ error: "The workspace could not be read." }, { status: 500 });
        }
      },
      PUT: async ({ request }) => {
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
          const { saveWorkspace } = await import("@/lib/workspace.server");
          const snapshot = await saveWorkspace(body);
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
