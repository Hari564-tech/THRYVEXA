import { execFile } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { createFileRoute } from "@tanstack/react-router";
import { dbSource } from "@/lib/db";
import { llmStatus } from "@/lib/llm.server";
import { usageTokens } from "@/lib/workspace.server";
import { extractOpenRouterByokKey } from "@/modules/model-gateway/executor.server";
import { resolveRequestUser } from "@/modules/security/auth-session.server";
import { redactSecrets } from "@/modules/security/redact";
import {
  getActiveWorkspaceDisplayName,
  resolveActiveWorkspaceRoot,
} from "@/modules/workspace/workspace-root.server";

const execFileAsync = promisify(execFile);

async function safeGit(args: string[], cwd = resolveActiveWorkspaceRoot()): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync("git", args, {
      cwd,
      timeout: 3000,
    });
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

function listDirectoryNames(dirPath: string): string[] {
  try {
    return readdirSync(dirPath, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
  } catch {
    return [];
  }
}

function listSkillNames(dirPath: string): string[] {
  try {
    return readdirSync(dirPath, { withFileTypes: true })
      .filter((d) => d.isFile() && d.name.endsWith(".md"))
      .map((d) => d.name);
  } catch {
    return [];
  }
}

export const Route = createFileRoute("/api/ide-status")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const root = resolveActiveWorkspaceRoot();
        const user = await resolveRequestUser(request).catch(() => null);
        const hasByok = Boolean(extractOpenRouterByokKey(request));

        if (!user) {
          const llm = llmStatus(false);
          return Response.json({
            ok: true,
            workspaceName: "THRYVEXA",
            database: dbSource,
            tokens: 0,
            llm: {
              ai: llm.ai,
              provider: llm.provider,
              model: llm.model,
              cloud: llm.cloud,
              providers: [],
            },
            session: { authenticated: false, id: null, email: null, name: null },
          });
        }

        const [branch, headSha, dirtyRaw, llm, tokens] = await Promise.all([
          safeGit(["rev-parse", "--abbrev-ref", "HEAD"], root),
          safeGit(["rev-parse", "--short", "HEAD"], root),
          safeGit(["status", "--porcelain"], root),
          Promise.resolve(llmStatus(hasByok)),
          usageTokens(),
        ]);

        const grokSkills = listDirectoryNames(join(root, ".grok", "skills"));
        const agentRules = listSkillNames(join(root, ".agents", "rules"));
        const changedFiles = dirtyRaw
          ? redactSecrets(dirtyRaw)
              .split(/\r?\n/)
              .filter(Boolean)
              .slice(0, 40)
          : [];

        return Response.json({
          ok: true,
          workspaceName: `THRYVEXA · ${getActiveWorkspaceDisplayName(root)}`,
          workspaceRoot: root,
          branch: branch ?? "uninitialized",
          headSha: headSha ?? "none",
          dirtyCount: changedFiles.length,
          changedFiles,
          database: dbSource,
          hasSupabaseSql: existsSync(join(root, "supabase", "migrations", "0001_nexus_core.sql")),
          hasDockerEnv: existsSync("/.dockerenv"),
          tokens,
          llm,
          session: { authenticated: true, id: user.id, email: user.email, name: user.name ?? null },
          skills: {
            grokSkills,
            agentRules,
          },
        });
      },
    },
  },
});
