import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { runBrowserQa } from "../browser-tools/qa.server.ts";
import { readWorkspaceFile } from "../file-system/workspace-reader.server.ts";
import type { SqlClient } from "../projects/projects.server.ts";
import { resolveSafeWorkspacePath } from "../security/path-guard.ts";
import { redactSecrets } from "../security/redact.ts";
import { runRestrictedCommand } from "../terminal/runner.server.ts";
import { computeWorkspaceFileHashes } from "./context-engine.server.ts";
import type { LoopVerificationRecord } from "./types.ts";

async function resolveSql(sqlOverride?: SqlClient): Promise<SqlClient> {
  if (sqlOverride) return sqlOverride;
  const { getSql } = await import("@/lib/db");
  return getSql();
}

const SECRET_FINDING_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: "OpenAI/OpenRouter live key prefix", regex: /\bsk-(?:proj-|or-v1-)?[A-Za-z0-9_-]{24,}\b/ },
  { label: "Google API key prefix", regex: /\bAIza[0-9A-Za-z_-]{30,}\b/ },
  { label: "GitHub PAT token prefix", regex: /\b(?:ghp_|github_pat_)[0-9A-Za-z_]{20,}\b/ },
  { label: "Unsafe eval() call", regex: /\beval\s*\(/ },
];

async function persistVerification(
  rec: Omit<LoopVerificationRecord, "id" | "createdAt">,
  sqlOverride?: SqlClient,
): Promise<LoopVerificationRecord> {
  const sql = await resolveSql(sqlOverride);
  const id = `ver_${randomUUID()}`;
  const createdAt = new Date().toISOString();
  await sql.query(
    `insert into ide_loop_verifications
       (id, run_id, task_id, project_id, verifier_tool, command_or_check, input_snapshot_hash, passed, exit_code, stale, evidence_summary, details)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, false, $10, $11)`,
    [
      id,
      rec.runId,
      rec.taskId,
      rec.projectId,
      rec.verifierTool,
      rec.commandOrCheck,
      rec.inputSnapshotHash,
      rec.passed,
      rec.exitCode,
      redactSecrets(rec.evidenceSummary).slice(0, 1200),
      JSON.stringify(rec.details ?? {}),
    ],
  );
  return { ...rec, id, createdAt };
}

function readPackageScripts(workspaceRoot: string): Record<string, string> {
  const pkgPath = join(workspaceRoot, "package.json");
  if (!existsSync(pkgPath)) return {};
  try {
    const parsed = JSON.parse(readFileSync(pkgPath, "utf8")) as { scripts?: Record<string, string> };
    return parsed.scripts ?? {};
  } catch {
    return {};
  }
}

export async function runIndependentVerification(opts: {
  runId: string;
  taskId?: string | null;
  projectId: string;
  workspaceRoot: string;
  changedFiles: Array<{ path: string; op: string }>;
  checks: Array<"files" | "typecheck" | "lint" | "test" | "build" | "browser_qa" | "security">;
  explicitTestCommand?: string;
  sqlOverride?: SqlClient;
}): Promise<{
  allPassed: boolean;
  checks: LoopVerificationRecord[];
  failedChecks: LoopVerificationRecord[];
  snapshotHash: string;
}> {
  const { rootHash: snapshotHash } = computeWorkspaceFileHashes(opts.workspaceRoot);
  const results: LoopVerificationRecord[] = [];
  const scripts = readPackageScripts(opts.workspaceRoot);

  for (const check of opts.checks) {
    if (check === "files") {
      const targetFiles = opts.changedFiles.filter((f) => f.op !== "delete");
      const missing: string[] = [];
      for (const item of targetFiles) {
        try {
          const safe = resolveSafeWorkspacePath(opts.workspaceRoot, item.path);
          if (!existsSync(safe.absolutePath) || !statSync(safe.absolutePath).isFile()) {
            missing.push(item.path);
          }
        } catch {
          missing.push(item.path);
        }
      }
      const passed = missing.length === 0;
      results.push(
        await persistVerification(
          {
            runId: opts.runId,
            taskId: opts.taskId ?? null,
            projectId: opts.projectId,
            verifierTool: "filesystem_verifier",
            commandOrCheck: `verify_files (${targetFiles.length} path(s))`,
            inputSnapshotHash: snapshotHash,
            passed,
            exitCode: passed ? 0 : 1,
            stale: false,
            evidenceSummary: passed
              ? `Verified ${targetFiles.length} written file(s) exist cleanly on disk.`
              : `Missing expected output file(s): ${missing.join(", ")}`,
            details: { checkedPaths: targetFiles.map((f) => f.path), missing },
          },
          opts.sqlOverride,
        ),
      );
      continue;
    }

    if (check === "security") {
      const findings: string[] = [];
      for (const item of opts.changedFiles.filter((f) => f.op !== "delete")) {
        try {
          const file = readWorkspaceFile(opts.workspaceRoot, item.path);
          for (const rule of SECRET_FINDING_PATTERNS) {
            if (rule.regex.test(file.content)) {
              findings.push(`${file.path}: detected ${rule.label}`);
            }
          }
        } catch {
          /* ignore non-text */
        }
      }
      const passed = findings.length === 0;
      results.push(
        await persistVerification(
          {
            runId: opts.runId,
            taskId: opts.taskId ?? null,
            projectId: opts.projectId,
            verifierTool: "security_scanner",
            commandOrCheck: "static_secret_and_injection_scan",
            inputSnapshotHash: snapshotHash,
            passed,
            exitCode: passed ? 0 : 1,
            stale: false,
            evidenceSummary: passed
              ? "Security scan clean across modified files (0 hardcoded secrets or unsafe eval patterns)."
              : `Security scan flagged ${findings.length} issue(s): ${findings.join("; ")}`,
            details: { findings },
          },
          opts.sqlOverride,
        ),
      );
      continue;
    }

    if (check === "browser_qa") {
      const htmlTarget =
        opts.changedFiles.find((f) => f.op !== "delete" && f.path.toLowerCase().endsWith(".html"))?.path ??
        (existsSync(join(opts.workspaceRoot, "index.html")) ? "index.html" : null);
      if (!htmlTarget) continue;

      try {
        const htmlContent = readWorkspaceFile(opts.workspaceRoot, htmlTarget).content;
        const qa = await runBrowserQa({
          srcDoc: htmlContent,
          captureScreenshots: false,
          checkViewports: true,
        });
        results.push(
          await persistVerification(
            {
              runId: opts.runId,
              taskId: opts.taskId ?? null,
              projectId: opts.projectId,
              verifierTool: "playwright_qa",
              commandOrCheck: `playwright_render (${htmlTarget})`,
              inputSnapshotHash: snapshotHash,
              passed: qa.passed,
              exitCode: qa.passed ? 0 : 1,
              stale: false,
              evidenceSummary: qa.summary,
              details: {
                title: qa.title,
                consoleErrors: qa.consoleErrors,
                pageErrors: qa.pageErrors,
                desktopOverflow: qa.desktop.hasHorizontalOverflow,
                mobileOverflow: qa.mobile?.hasHorizontalOverflow ?? false,
              },
            },
            opts.sqlOverride,
          ),
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Playwright QA check failed";
        results.push(
          await persistVerification(
            {
              runId: opts.runId,
              taskId: opts.taskId ?? null,
              projectId: opts.projectId,
              verifierTool: "playwright_qa",
              commandOrCheck: `playwright_render (${htmlTarget})`,
              inputSnapshotHash: snapshotHash,
              passed: false,
              exitCode: 1,
              stale: false,
              evidenceSummary: redactSecrets(msg),
              details: { error: redactSecrets(msg) },
            },
            opts.sqlOverride,
          ),
        );
      }
      continue;
    }

    let cmd: string | null = null;
    if (check === "test" && opts.explicitTestCommand) {
      cmd = opts.explicitTestCommand;
    } else if (check === "typecheck" && scripts.typecheck) {
      cmd = "npm run typecheck";
    } else if (check === "lint" && scripts.lint) {
      cmd = "npm run lint";
    } else if (check === "test" && scripts.test) {
      cmd = "npm test";
    } else if (check === "build" && scripts.build) {
      cmd = "npm run build";
    }

    if (!cmd) continue;

    try {
      const cmdRes = await runRestrictedCommand({
        workspaceRoot: opts.workspaceRoot,
        command: cmd,
        timeoutMs: 60_000,
      });
      results.push(
        await persistVerification(
          {
            runId: opts.runId,
            taskId: opts.taskId ?? null,
            projectId: opts.projectId,
            verifierTool: `command_${check}`,
            commandOrCheck: cmd,
            inputSnapshotHash: snapshotHash,
            passed: cmdRes.ok,
            exitCode: cmdRes.exitCode,
            stale: false,
            evidenceSummary: cmdRes.ok
              ? `\`${cmd}\` passed in ${cmdRes.durationMs}ms.`
              : `\`${cmd}\` failed (exit ${cmdRes.exitCode}): ${redactSecrets(`${cmdRes.stderr}\n${cmdRes.stdout}`).slice(0, 400)}`,
            details: {
              exitCode: cmdRes.exitCode,
              durationMs: cmdRes.durationMs,
              diagnostics: cmdRes.diagnostics.slice(0, 12),
              stderrTail: redactSecrets(cmdRes.stderr).slice(-600),
              stdoutTail: redactSecrets(cmdRes.stdout).slice(-600),
            },
          },
          opts.sqlOverride,
        ),
      );
    } catch (err) {
      results.push(
        await persistVerification(
          {
            runId: opts.runId,
            taskId: opts.taskId ?? null,
            projectId: opts.projectId,
            verifierTool: `command_${check}`,
            commandOrCheck: cmd,
            inputSnapshotHash: snapshotHash,
            passed: false,
            exitCode: 1,
            stale: false,
            evidenceSummary: redactSecrets(err instanceof Error ? err.message : `Failed to run ${cmd}`),
            details: {},
          },
          opts.sqlOverride,
        ),
      );
    }
  }

  const failedChecks = results.filter((r) => !r.passed);
  return {
    allPassed: failedChecks.length === 0,
    checks: results,
    failedChecks,
    snapshotHash,
  };
}
