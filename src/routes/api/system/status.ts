import { createFileRoute } from "@tanstack/react-router";
import { getSql } from "@/lib/db";
import { extractOpenRouterByokKey } from "@/modules/model-gateway/executor.server";
import { resolveRequestUser } from "@/modules/security/auth-session.server";
import { getSystemInfrastructureStatus } from "@/modules/system/status.server";
import { resolveActiveWorkspaceRoot } from "@/modules/workspace/workspace-root.server";

export const Route = createFileRoute("/api/system/status")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const user = await resolveRequestUser(request);
        const sql = await getSql();
        const status = await getSystemInfrastructureStatus({
          workspaceRoot: resolveActiveWorkspaceRoot(),
          hasSessionByok: Boolean(extractOpenRouterByokKey(request)),
          sqlOverride: sql,
        });

        // Omit detailed host telemetry unless authenticated
        if (!user) {
          return Response.json({
            ok: status.ok,
            cloudReady: status.cloudReady,
            checkedAt: status.checkedAt,
            services: status.services.map((s) => ({
              id: s.id,
              name: s.name,
              state: s.state,
              latencyMs: s.latencyMs,
            })),
          });
        }

        return Response.json(status);
      },
    },
  },
});
