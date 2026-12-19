import { randomUUID } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { runBrowserQa } from "../browser-tools/qa.server.ts";
import { readWorkspaceFile } from "../file-system/workspace-reader.server.ts";
import type { SqlClient } from "../projects/projects.server.ts";
import { resolveSafeWorkspacePath } from "../security/path-guard.ts";
import { redactSecrets } from "../security/redact.ts";
import {
  runProjectVerification,
  type ProjectCheckKind,
  type ProjectVerificationReport,
} from "../verifier/project-verifier.server.ts";
import { computeWorkspaceFileHashes } from "./context-engine.server.ts";
import type { LoopVerificationRecord } from "./types.ts";

async function resolveSql(sqlOverride?: SqlClient): Promise<SqlClient> {
  if (sqlOverride) return sqlOverride;
  const { getSql } = await import("../../lib/db.ts");
  return getSql();
}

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
  projectReport: ProjectVerificationReport | null;
}> {
  const { rootHash: snapshotHash } = computeWorkspaceFileHashes(opts.workspaceRoot);
  const results: LoopVerificationRecord[] = [];

  if (opts.checks.includes("files")) {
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
  }

  const projectChecks = opts.checks.filter(
    (c): c is ProjectCheckKind =>
      c === "typecheck" || c === "lint" || c === "test" || c === "build" || c === "security",
  );

  let projectReport: ProjectVerificationReport | null = null;
  if (projectChecks.length > 0) {
    let targetFilesContent: Array<{ path: string; content: string }> | undefined;
    if (projectChecks.includes("security") && opts.changedFiles.length > 0) {
      const collected: Array<{ path: string; content: string }> = [];
      for (const item of opts.changedFiles.filter((f) => f.op !== "delete")) {
        try {
          const f = readWorkspaceFile(opts.workspaceRoot, item.path);
          collected.push({ path: f.path, content: f.content });
        } catch {
          /* ignore non-text */
        }
      }
      if (collected.length > 0) {
        targetFilesContent = collected;
      }
    }

    projectReport = await runProjectVerification(opts.workspaceRoot, {
      checks: projectChecks,
      explicitCommands: opts.explicitTestCommand ? { test: opts.explicitTestCommand } : undefined,
      targetFiles: targetFilesContent,
      timeoutMs: 60_000,
    });

    for (const checkRes of projectReport.checks) {
      if (checkRes.skipped) {
        continue;
      }
      const verifierTool =
        checkRes.kind === "security" ? "security_scanner" : `command_${checkRes.kind}`;
      const commandOrCheck =
        checkRes.kind === "security"
          ? "static_secret_and_injection_scan"
          : checkRes.command || checkRes.kind;
      results.push(
        await persistVerification(
          {
            runId: opts.runId,
            taskId: opts.taskId ?? null,
            projectId: opts.projectId,
            verifierTool,
            commandOrCheck,
            inputSnapshotHash: projectReport.snapshotHash || snapshotHash,
            passed: checkRes.passed,
            exitCode: checkRes.exitCode,
            stale: false,
            evidenceSummary: checkRes.summary,
            details: {
              status: checkRes.status,
              skipped: checkRes.skipped,
              exitCode: checkRes.exitCode,
              durationMs: checkRes.durationMs,
              diagnostics: checkRes.diagnostics.slice(0, 20),
              findings:
                checkRes.kind === "security"
                  ? (projectReport.securityReport?.findings ?? []).map(
                      (f) => `${f.file}:${f.line} [${f.ruleId}] ${f.message}`,
                    )
                  : undefined,
              stderrTail: redactSecrets(checkRes.stderr).slice(-600),
              stdoutTail: redactSecrets(checkRes.stdout).slice(-600),
            },
          },
          opts.sqlOverride,
        ),
      );
    }
  }

  if (opts.checks.includes("browser_qa")) {
    const htmlTarget =
      opts.changedFiles.find((f) => f.op !== "delete" && f.path.toLowerCase().endsWith(".html"))?.path ??
      (existsSync(join(opts.workspaceRoot, "index.html")) ? "index.html" : null);
    if (htmlTarget) {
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
    }
  }

  const failedChecks = results.filter((r) => !r.passed);
  return {
    allPassed: failedChecks.length === 0,
    checks: results,
    failedChecks,
    snapshotHash: projectReport?.snapshotHash || snapshotHash,
    projectReport,
  };
}
