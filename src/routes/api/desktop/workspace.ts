import { createFileRoute } from "@tanstack/react-router";
import { UnauthorizedError } from "@/lib/auth/verify.server";
import { requireApiUser, resolveRequestUser } from "@/modules/security/auth-session.server";
import { redactSecrets } from "@/modules/security/redact";
import {
  WorkspaceRootError,
  getActiveWorkspaceDisplayName,
  isDesktopMode,
  resolveActiveWorkspaceRoot,
  setActiveDesktopWorkspaceRoot,
} from "@/modules/workspace/workspace-root.server";

export const Route = createFileRoute("/api/desktop/workspace")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          await resolveRequestUser(request).catch(() => null);
          const root = resolveActiveWorkspaceRoot();
          return Response.json({
            ok: true,
            desktopMode: isDesktopMode(),
            activeWorkspacePath: root,
            rootName: getActiveWorkspaceDisplayName(root),
          });
        } catch (err) {
          return Response.json(
            { ok: false, error: redactSecrets(err instanceof Error ? err.message : "Failed to inspect workspace.") },
            { status: 500 },
          );
        }
      },

      POST: async ({ request }) => {
        try {
          await requireApiUser(request);
        } catch (err) {
          if (err instanceof UnauthorizedError) {
            return Response.json({ ok: false, error: "Authentication required." }, { status: 401 });
          }
          return Response.json({ ok: false, error: "Authentication error." }, { status: 500 });
        }

        const body = (await request.json().catch(() => null)) as { path?: string } | null;
        try {
          const result = setActiveDesktopWorkspaceRoot(body?.path ?? "");
          return Response.json({
            ok: true,
            desktopMode: true,
            ...result,
          });
        } catch (err) {
          const status = err instanceof WorkspaceRootError ? err.status : 500;
          return Response.json(
            { ok: false, error: redactSecrets(err instanceof Error ? err.message : "Failed to switch workspace.") },
            { status },
          );
        }
      },
    },
  },
});
