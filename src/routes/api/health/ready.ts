import { createFileRoute } from "@tanstack/react-router";
import { getSql } from "@/lib/db";

export const Route = createFileRoute("/api/health/ready")({
  server: {
    handlers: {
      GET: async () => {
        const started = Date.now();
        try {
          const sql = await getSql();
          await sql.query("select 1 as ok");
          return Response.json({
            ok: true,
            status: "ready",
            databaseLatencyMs: Date.now() - started,
            timestamp: new Date().toISOString(),
          });
        } catch (err) {
          return Response.json(
            {
              ok: false,
              status: "degraded",
              error: err instanceof Error ? err.message : "Database readiness check failed.",
            },
            { status: 503 },
          );
        }
      },
    },
  },
});
