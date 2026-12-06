import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/health/live")({
  server: {
    handlers: {
      GET: async () =>
        Response.json({
          ok: true,
          status: "live",
          uptimeSeconds: Math.round(process.uptime()),
          timestamp: new Date().toISOString(),
        }),
    },
  },
});
