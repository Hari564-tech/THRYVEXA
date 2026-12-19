import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  validateGeneratedProjectSecurity,
  type ProjectSecurityReport,
} from "../agent-runtime/scaffolder-guard.server.ts";
import { isProtectedWorkspacePath, resolveSafeWorkspacePath } from "../security/path-guard.ts";
import { redactSecrets } from "../security/redact.ts";
import {
  runRestrictedCommand,
  type ParsedDiagnostic,
  type RunnerResult,
} from "../terminal/runner.server.ts";

export type ProjectCheckKind = "typecheck" | "lint" | "test" | "build" | "security";

export type ProjectCheckStatus = "passed" | "failed" | "skipped";

export interface ProjectDiagnostic extends ParsedDiagnostic {
  ruleId?: string;
  checkKind: ProjectCheckKind;
}

export interface ProjectCheckResult {
  kind: ProjectCheckKind;
  status: ProjectCheckStatus;
  passed: boolean;
  skipped: boolean;
  command: string | null;
  exitCode: number | null;
  durationMs: number;
  summary: string;
  stdout: string;
  stderr: string;
  diagnostics: ProjectDiagnostic[];
}

export interface ProjectVerificationOptions {
  checks?: ProjectCheckKind[];
  explicitCommands?: Partial<Record<Exclude<ProjectCheckKind, "security">, string>>;
  approved?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
  targetFiles?: ReadonlyArray<{ path: string; content: string }>;
  runCommandFn?: (opts: {
    workspaceRoot: string;
    command: string;
    approved?: boolean;
    timeoutMs?: number;
    signal?: AbortSignal;
  }) => Promise<RunnerResult>;
}

export interface ProjectVerificationReport {
  ok: boolean;
  workspaceRoot: string;
  snapshotHash: string;
  fileCount: number;
  fileHashes: Record<string, string>;
  checks: ProjectCheckResult[];
  failedChecks: ProjectCheckResult[];
  skippedChecks: ProjectCheckResult[];
  diagnostics: ProjectDiagnostic[];
  securityReport: ProjectSecurityReport | null;
  summary: string;
  durationMs: number;
}

const SKIP_HASH_DIRS = new Set([
  "node_modules",
  ".git",
  ".next",
  ".output",
  ".desktop-output",
  ".vercel",
  ".nitro",
  ".tanstack",
  ".nexus-data",
  "dist",
  "dist-electron",
  "dist-electron-main",
  "build",
  "coverage",
  "screenshots",
]);

const MAX_HASH_FILES = 500;
const MAX_HASH_FILE_BYTES = 512 * 1024;
const MAX_LOG_CHARS = 4000;

export function computeProjectSnapshotHashes(workspaceRoot: string): {
  snapshotHash: string;
  fileHashes: Record<string, string>;
  fileCount: number;
} {
  const fileHashes: Record<string, string> = {};
  if (!workspaceRoot || !existsSync(workspaceRoot)) {
    return {
      snapshotHash: createHash("sha256").update("empty").digest("hex"),
      fileHashes,
      fileCount: 0,
    };
  }

  let count = 0;
  const walk = (relDir: string, depth: number) => {
    if (depth > 6 || count >= MAX_HASH_FILES) return;
    let absDir: string;
    try {
      absDir =
        relDir === "."
          ? resolveSafeWorkspacePath(workspaceRoot, ".").absolutePath
          : resolveSafeWorkspacePath(workspaceRoot, relDir).absolutePath;
    } catch {
      return;
    }
    let entries;
    try {
      entries = readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (count >= MAX_HASH_FILES) break;
      const rel = relDir === "." ? entry.name : `${relDir}/${entry.name}`;
      if (entry.isDirectory()) {
        if (SKIP_HASH_DIRS.has(entry.name) || isProtectedWorkspacePath(rel).protected) continue;
        walk(rel, depth + 1);
      } else if (entry.isFile()) {
        if (isProtectedWorkspacePath(rel).protected) continue;
        try {
          const safe = resolveSafeWorkspacePath(workspaceRoot, rel);
          const st = statSync(safe.absolutePath);
          if (!st.isFile() || st.size > MAX_HASH_FILE_BYTES) continue;
          fileHashes[safe.relativePath] = createHash("sha256")
            .update(readFileSync(safe.absolutePath))
            .digest("hex");
          count += 1;
        } catch {
          /* skip unreadable file */
        }
      }
    }
  };

  walk(".", 0);
  const canonical = Object.keys(fileHashes)
    .sort()
    .map((p) => `${p}:${fileHashes[p]}`)
    .join("\n");
  const snapshotHash = createHash("sha256")
    .update(canonical || "empty")
    .digest("hex");

  return {
    snapshotHash,
    fileHashes,
    fileCount: count,
  };
}

function readPackageScripts(workspaceRoot: string): {
  hasPackageJson: boolean;
  scripts: Record<string, string>;
} {
  const pkgPath = join(workspaceRoot, "package.json");
  if (!existsSync(pkgPath)) {
    return { hasPackageJson: false, scripts: {} };
  }
  try {
    const parsed = JSON.parse(readFileSync(pkgPath, "utf8")) as {
      scripts?: Record<string, unknown>;
    };
    const scripts: Record<string, string> = {};
    if (parsed.scripts && typeof parsed.scripts === "object") {
      for (const [k, v] of Object.entries(parsed.scripts)) {
        if (typeof v === "string" && v.trim()) {
          scripts[k] = v.trim();
        }
      }
    }
    return { hasPackageJson: true, scripts };
  } catch {
    return { hasPackageJson: true, scripts: {} };
  }
}

function resolveCheckCommand(
  kind: Exclude<ProjectCheckKind, "security">,
  workspaceRoot: string,
  scripts: Record<string, string>,
  explicit?: string,
): { command: string | null; skipReason?: string } {
  if (explicit?.trim()) {
    return { command: explicit.trim() };
  }
  if (kind === "typecheck") {
    if (scripts.typecheck) return { command: "npm run typecheck" };
    if (scripts["type-check"]) return { command: "npm run type-check" };
    if (
      existsSync(join(workspaceRoot, "tsconfig.json")) &&
      existsSync(join(workspaceRoot, "node_modules", "typescript", "bin", "tsc"))
    ) {
      return { command: "npx tsc --noEmit" };
    }
    return {
      command: null,
      skipReason: "No typecheck script in package.json (or local TypeScript compiler) detected.",
    };
  }
  if (kind === "lint") {
    if (scripts.lint) return { command: "npm run lint" };
    return { command: null, skipReason: "No lint script declared in package.json." };
  }
  if (kind === "test") {
    if (scripts.test && !/no test specified/i.test(scripts.test)) {
      return { command: "npm test" };
    }
    return { command: null, skipReason: "No executable test script declared in package.json." };
  }
  if (kind === "build") {
    if (scripts.build) return { command: "npm run build" };
    return { command: null, skipReason: "No build script declared in package.json." };
  }
  return { command: null, skipReason: "Unsupported check kind." };
}

/**
 * Runs deterministic verification checks (`typecheck`, `lint`, `test`, `build`, `security`)
 * against `workspaceRoot` using shell-free `runRestrictedCommand` (`shell: false`),
 * skips missing package.json scripts cleanly as `"skipped"`, computes deterministic snapshot hashes,
 * and returns structured diagnostics for automated repair loops.
 */
export async function runProjectVerification(
  workspaceRoot: string,
  options: ProjectVerificationOptions = {},
): Promise<ProjectVerificationReport> {
  const startedAt = Date.now();
  const checksToRun: ProjectCheckKind[] = options.checks?.length
    ? options.checks
    : ["typecheck", "lint", "test", "build", "security"];

  const { snapshotHash, fileHashes, fileCount } = computeProjectSnapshotHashes(workspaceRoot);
  const { scripts } = readPackageScripts(workspaceRoot);
  const runCmd = options.runCommandFn ?? runRestrictedCommand;
  const timeoutMs = Math.max(2_000, Math.min(90_000, options.timeoutMs ?? 60_000));

  const checks: ProjectCheckResult[] = [];
  const allDiagnostics: ProjectDiagnostic[] = [];
  let securityReport: ProjectSecurityReport | null = null;

  for (const kind of checksToRun) {
    if (kind === "security") {
      const secStarted = Date.now();
      securityReport = validateGeneratedProjectSecurity(
        options.targetFiles ?? workspaceRoot,
      );
      const secDiagnostics: ProjectDiagnostic[] = securityReport.findings.map((f) => ({
        severity: f.severity === "medium" ? "warning" : "error",
        file: f.file,
        line: f.line,
        column: 1,
        message: `[${f.ruleId}] ${f.message}`,
        source: "scaffolder-guard",
        ruleId: f.ruleId,
        checkKind: "security",
      }));
      allDiagnostics.push(...secDiagnostics);
      checks.push({
        kind: "security",
        status: securityReport.ok ? "passed" : "failed",
        passed: securityReport.ok,
        skipped: false,
        command: "validateGeneratedProjectSecurity",
        exitCode: securityReport.ok ? 0 : 1,
        durationMs: Date.now() - secStarted,
        summary: securityReport.summary,
        stdout: securityReport.ok ? securityReport.summary : "",
        stderr: securityReport.ok
          ? ""
          : securityReport.findings
              .slice(0, 12)
              .map((f) => `${f.file}:${f.line} [${f.severity}] ${f.ruleId}: ${f.message}`)
              .join("\n"),
        diagnostics: secDiagnostics,
      });
      continue;
    }

    const resolved = resolveCheckCommand(
      kind,
      workspaceRoot,
      scripts,
      options.explicitCommands?.[kind],
    );

    if (!resolved.command) {
      checks.push({
        kind,
        status: "skipped",
        passed: true,
        skipped: true,
        command: null,
        exitCode: null,
        durationMs: 0,
        summary: resolved.skipReason || `Skipped ${kind}: script not configured.`,
        stdout: "",
        stderr: "",
        diagnostics: [],
      });
      continue;
    }

    try {
      const cmdRes = await runCmd({
        workspaceRoot,
        command: resolved.command,
        approved: options.approved,
        timeoutMs,
        signal: options.signal,
      });
      const diags: ProjectDiagnostic[] = cmdRes.diagnostics.map((d) => ({
        ...d,
        checkKind: kind,
      }));
      if (!cmdRes.ok && diags.length === 0) {
        const snippet = redactSecrets(`${cmdRes.stderr}\n${cmdRes.stdout}`.trim()).slice(0, 400);
        diags.push({
          severity: "error",
          file: "package.json",
          line: 1,
          column: 1,
          message: snippet || `Command "${resolved.command}" exited with code ${cmdRes.exitCode ?? "unknown"}.`,
          source: kind,
          checkKind: kind,
        });
      }
      allDiagnostics.push(...diags);

      const safeStdout = redactSecrets(cmdRes.stdout).slice(-MAX_LOG_CHARS);
      const safeStderr = redactSecrets(cmdRes.stderr).slice(-MAX_LOG_CHARS);
      checks.push({
        kind,
        status: cmdRes.ok ? "passed" : "failed",
        passed: cmdRes.ok,
        skipped: false,
        command: resolved.command,
        exitCode: cmdRes.exitCode,
        durationMs: cmdRes.durationMs,
        summary: cmdRes.ok
          ? `${kind} (\`${resolved.command}\`) passed in ${cmdRes.durationMs}ms.`
          : `${kind} (\`${resolved.command}\`) failed (exit ${cmdRes.exitCode ?? "err"}): ${redactSecrets(`${safeStderr}\n${safeStdout}`).trim().slice(0, 300)}`,
        stdout: safeStdout,
        stderr: safeStderr,
        diagnostics: diags,
      });
    } catch (err) {
      const errMsg = redactSecrets(
        err instanceof Error ? err.message : `Verification command "${resolved.command}" failed.`,
      );
      const diag: ProjectDiagnostic = {
        severity: "error",
        file: "package.json",
        line: 1,
        column: 1,
        message: errMsg,
        source: kind,
        checkKind: kind,
      };
      allDiagnostics.push(diag);
      checks.push({
        kind,
        status: "failed",
        passed: false,
        skipped: false,
        command: resolved.command,
        exitCode: 1,
        durationMs: 0,
        summary: `${kind} (\`${resolved.command}\`) blocked/errored: ${errMsg}`,
        stdout: "",
        stderr: errMsg,
        diagnostics: [diag],
      });
    }
  }

  const failedChecks = checks.filter((c) => !c.passed);
  const skippedChecks = checks.filter((c) => c.skipped);
  const passedCount = checks.filter((c) => c.status === "passed").length;
  const ok = failedChecks.length === 0;

  const summary = ok
    ? `Project verification passed (${passedCount} passed, ${skippedChecks.length} skipped, snapshot ${snapshotHash.slice(0, 10)}).`
    : `Project verification failed on ${failedChecks.map((c) => c.kind).join(", ")} (${passedCount} passed, ${skippedChecks.length} skipped, ${allDiagnostics.length} diagnostic(s)).`;

  return {
    ok,
    workspaceRoot,
    snapshotHash,
    fileCount,
    fileHashes,
    checks,
    failedChecks,
    skippedChecks,
    diagnostics: allDiagnostics.slice(0, 100),
    securityReport,
    summary,
    durationMs: Date.now() - startedAt,
  };
}
