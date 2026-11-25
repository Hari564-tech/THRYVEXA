import { createFileRoute } from "@tanstack/react-router";
import { PathSecurityError } from "@/modules/security/path-guard";
import { redactSecrets } from "@/modules/security/redact";
import {
  listWorkspaceTree,
  readWorkspaceFile,
  searchWorkspaceText,
} from "@/modules/file-system/workspace-reader.server";

export const Route = createFileRoute("/api/ide-files")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const url = new URL(request.url);
        const action = url.searchParams.get("action") ?? "tree";
        const workspaceRoot = process.cwd();

        try {
          if (action === "tree") {
            const tree = listWorkspaceTree(workspaceRoot, 5);
            return Response.json({
              ok: true,
              rootName: "TYC OPUS OPENSOURCE",
              ...tree,
            });
          }

          if (action === "read") {
            const path = url.searchParams.get("path") ?? "";
            const file = readWorkspaceFile(workspaceRoot, path);
            return Response.json({ ok: true, file });
          }

          if (action === "search") {
            const q = url.searchParams.get("q") ?? "";
            const matches = searchWorkspaceText(workspaceRoot, q, 60);
            return Response.json({ ok: true, matches });
          }

          return Response.json({ ok: false, error: "Unsupported action." }, { status: 400 });
        } catch (err) {
          const message = redactSecrets(err instanceof Error ? err.message : "File operation failed.");
          const status = err instanceof PathSecurityError ? 403 : 400;
          return Response.json({ ok: false, error: message }, { status });
        }
      },
    },
  },
});
