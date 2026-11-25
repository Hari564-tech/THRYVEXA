import { execFile } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { createFileRoute } from "@tanstack/react-router";
import { dbSource } from "@/lib/db";
import { llmStatus } from "@/lib/llm.server";
import { usageTokens } from "@/lib/workspace.server";
import { redactSecrets } from "@/modules/security/redact";

const execFileAsync = promisify(execFile);

async function safeGit(args: string[]): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync("git", args, {
      cwd: process.cwd(),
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
      GET: async () => {
        const root = process.cwd();
        const [branch, headSha, dirtyRaw, llm, tokens] = await Promise.all([
          safeGit(["rev-parse", "--abbrev-ref", "HEAD"]),
          safeGit(["rev-parse", "--short", "HEAD"]),
          safeGit(["status", "--porcelain"]),
          Promise.resolve(llmStatus()),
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
          workspaceName: "NEXUS IDE · TYC OPUS",
          branch: branch ?? "uninitialized",
          headSha: headSha ?? "none",
          dirtyCount: changedFiles.length,
          changedFiles,
          database: dbSource,
          hasSupabaseSql: existsSync(join(root, "supabase", "migrations", "0001_nexus_core.sql")),
          hasDockerEnv: existsSync("/.dockerenv"),
          tokens,
          llm,
          skills: {
            grokSkills,
            agentRules,
          },
        });
      },
    },
  },
});
