import { execFile } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { createFileRoute } from "@tanstack/react-router";
import { dbSource, getSql } from "@/lib/db";
import { llmStatus } from "@/lib/llm.server";
import { extractOpenRouterByokKey } from "@/modules/model-gateway/executor.server";
import { OllamaProvider } from "@/modules/model-gateway/ollama.server";
import { loadMergedGatewayKeys } from "@/modules/model-gateway/provider-vault.server";
import { resolveRequestUser } from "@/modules/security/auth-session.server";
import { redactSecrets } from "@/modules/security/redact";
import { getUserSettings } from "@/modules/settings/user-settings.server";
import {
  getActiveWorkspaceDisplayName,
  resolveActiveWorkspaceRoot,
} from "@/modules/workspace/workspace-root.server";

const execFileAsync = promisify(execFile);

async function userUsageTokens(userId: string): Promise<number> {
  try {
    const sql = await getSql();
    const rows = await sql.query<{ total: number | string }>(
      "select coalesce(sum(prompt_tokens + completion_tokens), 0) as total from ide_model_usage where user_id = $1",
      [userId],
    );
    return Number(rows[0]?.total) || 0;
  } catch {
    return 0;
  }
}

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

        const sql = await getSql();
        const userSettings = await getUserSettings(user, sql).catch(() => null);
        const gatewayKeys = await loadMergedGatewayKeys(sql, user.id, request, userSettings).catch(() => ({}));
        const ollamaBaseUrl = userSettings?.preferences?.ollamaBaseUrl?.trim() || "http://127.0.0.1:11434";
        const ollamaModel = userSettings?.preferences?.ollamaDefaultModel?.trim() || "";
        const ollamaStatus = await new OllamaProvider({ baseUrl: ollamaBaseUrl, timeoutMs: 1200 })
          .testConnection()
          .catch(() => ({ ok: false }));

        const [branch, headSha, dirtyRaw, llm, tokens] = await Promise.all([
          safeGit(["rev-parse", "--abbrev-ref", "HEAD"], root),
          safeGit(["rev-parse", "--short", "HEAD"], root),
          safeGit(["status", "--porcelain"], root),
          Promise.resolve(
            llmStatus({
              hasByokOpenRouter: hasByok,
              ollamaReachable: ollamaStatus.ok,
              ollamaModel,
              ollamaBaseUrl,
              gatewayKeys,
            }),
          ),
          userUsageTokens(user.id),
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
