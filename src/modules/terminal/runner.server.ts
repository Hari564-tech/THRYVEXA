import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import type { SqlClient } from "../projects/projects.server.ts";
import {
  computeApprovalArtifactHash,
  requireApprovedArtifact,
} from "../security/approvals.server.ts";
import { classifyCommand, classifyCommandWithAuthority } from "../security/command-policy.ts";
import { isProtectedWorkspacePath, resolveSafeWorkspacePath } from "../security/path-guard.ts";
import { redactSecrets } from "../security/redact.ts";

export class CommandBlockedError extends Error {
  readonly status = 403;
  readonly tier = "blocked" as const;
  constructor(message: string) {
    super(message);
    this.name = "CommandBlockedError";
  }
}

export class CommandApprovalRequiredError extends Error {
  readonly status = 409;
  readonly tier = "approval_required" as const;
  readonly approvalId?: string;
  readonly artifactHash?: string;
  constructor(message: string, approvalId?: string, artifactHash?: string) {
    super(message);
    this.name = "CommandApprovalRequiredError";
    this.approvalId = approvalId;
    this.artifactHash = artifactHash;
  }
}

export interface ParsedDiagnostic {
  severity: "error" | "warning";
  file: string;
  line: number;
  column: number;
  message: string;
  source: string;
}

export interface RunnerResult {
  ok: boolean;
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  tier: string;
  stdout: string;
  stderr: string;
  diagnostics: ParsedDiagnostic[];
}

const MAX_OUTPUT_BYTES = 200_000;

function scrubbedChildEnv(): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!v) continue;
    if (/(?:API_KEY|SECRET|TOKEN|PASSWORD|DATABASE_URL|AUTH_)/i.test(k)) continue;
    out[k] = v;
  }
  return out;
}

function splitCommandArgs(raw: string): string[] {
  const args: string[] = [];
  let cur = "";
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (quote) {
      if (ch === quote && raw[i - 1] !== "\\") quote = null;
      else cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (cur) {
        args.push(cur);
        cur = "";
      }
      continue;
    }
    cur += ch;
  }
  if (cur) args.push(cur);
  return args;
}

const ALLOWED_BINARIES = new Set([
  "node",
  "npm",
  "npx",
  "pnpm",
  "yarn",
  "git",
  "gh",
  "tsc",
  "eslint",
  "prettier",
  "vitest",
  "playwright",
  "ls",
  "dir",
  "pwd",
  "get-location",
  "echo",
  "cat",
  "head",
  "tail",
  "get-content",
  "whoami",
  "which",
  "where",
]);

const WORKSPACE_NODE_BIN_MAP: Record<string, string> = {
  tsc: "typescript/bin/tsc",
  eslint: "eslint/bin/eslint.js",
  prettier: "prettier/bin/prettier.cjs",
  vitest: "vitest/vitest.mjs",
  playwright: "playwright/cli.js",
};

function findNpmFamilyCli(binName: "npm" | "npx", workspaceRoot?: string): string | null {
  const file = binName === "npm" ? "npm-cli.js" : "npx-cli.js";
  const pathDirs = (process.env.PATH ?? "")
    .split(process.platform === "win32" ? ";" : ":")
    .filter(Boolean);

  const nodeDirs = new Set<string>([dirname(process.execPath)]);
  try {
    nodeDirs.add(dirname(realpathSync(process.execPath)));
  } catch {
    /* ignore */
  }

  const candidates: string[] = [];

  // 1. Active npm_execpath (set whenever launched via npm/npx)
  const npmExec = process.env.npm_execpath?.trim();
  if (npmExec && npmExec.endsWith(".js")) {
    const base = npmExec.replace(/(?:npm|npx)-cli\.js$/i, "");
    candidates.push(join(dirname(npmExec), file), `${base}${file}`);
  }

  // 2. Sibling installations around Node executable (direct & symlink-resolved)
  for (const nodeDir of nodeDirs) {
    candidates.push(
      join(nodeDir, "node_modules", "npm", "bin", file),
      join(nodeDir, "..", "lib", "node_modules", "npm", "bin", file),
      join(nodeDir, "..", "share", "npm", "bin", file),
    );
  }

  // 3. Symlink targets & directories along PATH (handles Ubuntu/Debian/nvm/Homebrew symlinks)
  for (const dir of pathDirs) {
    for (const exeName of process.platform === "win32" ? [binName, `${binName}.cmd`] : [binName]) {
      const binCandidate = join(dir, exeName);
      if (existsSync(binCandidate)) {
        try {
          const resolved = realpathSync(binCandidate);
          if (/\.(?:mjs|cjs|js)$/i.test(resolved)) {
            candidates.push(resolved.endsWith(file) ? resolved : join(dirname(resolved), file));
          }
          candidates.push(
            join(dirname(resolved), "node_modules", "npm", "bin", file),
            join(dirname(resolved), "..", "lib", "node_modules", "npm", "bin", file),
          );
        } catch {
          /* ignore */
        }
      }
    }
    candidates.push(
      join(dir, "node_modules", "npm", "bin", file),
      join(dir, "..", "lib", "node_modules", "npm", "bin", file),
    );
  }

  // 4. Local workspace & standard POSIX global locations
  if (workspaceRoot) {
    candidates.push(join(workspaceRoot, "node_modules", "npm", "bin", file));
  }
  if (process.platform !== "win32") {
    candidates.push(
      `/usr/lib/node_modules/npm/bin/${file}`,
      `/usr/local/lib/node_modules/npm/bin/${file}`,
      `/usr/share/nodejs/npm/bin/${file}`,
      `/usr/share/npm/bin/${file}`,
    );
  }

  for (const c of candidates) {
    if (existsSync(c) && /\.(?:mjs|cjs|js)$/i.test(c)) return c;
  }
  return null;
}

function resolveSafeNpmScriptFallback(
  args: string[],
  workspaceRoot: string,
): { spawnBin: string; spawnArgs: string[]; extraEnv?: Record<string, string> } | null {
  const sub = args[0]?.toLowerCase();
  let scriptName: string | null = null;
  if (sub === "test") scriptName = "test";
  else if (sub === "run" && args[1]) scriptName = args[1];
  if (!scriptName) return null;

  const pkgPath = join(workspaceRoot, "package.json");
  if (!existsSync(pkgPath)) return null;
  try {
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { scripts?: Record<string, string> };
    const rawScript = pkg.scripts?.[scriptName]?.trim();
    if (!rawScript) return null;
    const innerVerdict = classifyCommand(rawScript);
    if (innerVerdict.tier === "blocked") return null;
    if (
      innerVerdict.tier === "approval_required" &&
      !innerVerdict.reason.startsWith("Unrecognized command")
    ) {
      return null;
    }
    const innerTokens = splitCommandArgs(rawScript);
    if (innerTokens.length === 0) return null;
    if (containsShellMetacharacters(rawScript, innerTokens)) return null;
    const innerBin = innerTokens[0].toLowerCase();
    if (!ALLOWED_BINARIES.has(innerBin) || innerBin === "npm" || innerBin === "npx") return null;
    return resolveExecutableInvocation(innerTokens[0], innerTokens.slice(1), workspaceRoot);
  } catch {
    return null;
  }
}

function resolveExecutableInvocation(
  bin: string,
  args: string[],
  workspaceRoot: string,
): { spawnBin: string; spawnArgs: string[]; extraEnv?: Record<string, string> } {
  const lower = bin.toLowerCase();
  const isElectronBinary =
    process.env.NEXUS_DESKTOP === "1" || Boolean((process.versions as Record<string, unknown>).electron);
  const nodeChildEnv = isElectronBinary ? { ELECTRON_RUN_AS_NODE: "1" } : undefined;
  if (lower === "node") {
    return { spawnBin: process.execPath, spawnArgs: args, extraEnv: nodeChildEnv };
  }
  if (lower === "npm" || lower === "npx") {
    const cli = findNpmFamilyCli(lower, workspaceRoot);
    if (cli) {
      return { spawnBin: process.execPath, spawnArgs: [cli, ...args], extraEnv: nodeChildEnv };
    }
    if (lower === "npm") {
      const scriptFallback = resolveSafeNpmScriptFallback(args, workspaceRoot);
      if (scriptFallback) return scriptFallback;
    }
    throw new CommandBlockedError(`Direct Node ${lower} CLI entrypoint unavailable without shell.`);
  }
  const pkgEntry = WORKSPACE_NODE_BIN_MAP[lower];
  if (pkgEntry) {
    const full = join(workspaceRoot, "node_modules", pkgEntry);
    if (existsSync(full)) {
      return { spawnBin: process.execPath, spawnArgs: [full, ...args], extraEnv: nodeChildEnv };
    }
  }
  return { spawnBin: bin, spawnArgs: args };
}

function containsShellMetacharacters(raw: string, tokens: string[]): string | null {
  if (/[\0\r\n]|`|\$\(|%[A-Za-z_][A-Za-z0-9_]*%/.test(raw)) {
    return "Control characters, subshells, and environment variable expansion are blocked.";
  }
  // Verify unquoted operators don't sneak through a direct argv call
  for (const tok of tokens) {
    if (/^(?:&&|\|\||[;|&><]|1>|2>|>>)$/.test(tok)) {
      return `Shell operator "${tok}" is blocked by direct-exec runner policy.`;
    }
  }
  return null;
}

function runBuiltinSafeInspect(
  bin: string,
  args: string[],
  cwd: string,
  workspaceRoot: string,
  started: number,
  tier: string,
): RunnerResult {
  if (bin === "echo") {
    const safeOut = redactSecrets(args.join(" "));
    return {
      ok: true,
      exitCode: 0,
      timedOut: false,
      durationMs: Date.now() - started,
      tier,
      stdout: `${safeOut}\n`,
      stderr: "",
      diagnostics: [],
    };
  }
  if (bin === "pwd" || bin === "get-location") {
    return {
      ok: true,
      exitCode: 0,
      timedOut: false,
      durationMs: Date.now() - started,
      tier,
      stdout: `${cwd}\n`,
      stderr: "",
      diagnostics: [],
    };
  }
  if (bin === "cat" || bin === "get-content" || bin === "head" || bin === "tail") {
    const targetArg = args.find((a) => !a.startsWith("-"));
    if (!targetArg) {
      return {
        ok: false,
        exitCode: 1,
        timedOut: false,
        durationMs: Date.now() - started,
        tier,
        stdout: "",
        stderr: `${bin}: missing file path argument.\n`,
        diagnostics: [],
      };
    }
    const resolved = resolveSafeWorkspacePath(workspaceRoot, targetArg);
    const prot = isProtectedWorkspacePath(resolved.relativePath);
    if (prot.protected) {
      throw new CommandBlockedError(prot.reason || `Access to "${resolved.relativePath}" is blocked.`);
    }
    if (!existsSync(resolved.absolutePath)) {
      return {
        ok: false,
        exitCode: 1,
        timedOut: false,
        durationMs: Date.now() - started,
        tier,
        stdout: "",
        stderr: `${bin}: ${resolved.relativePath}: No such file\n`,
        diagnostics: [],
      };
    }
    const lines = readFileSync(resolved.absolutePath, "utf8").slice(0, 64_000).split(/\r?\n/);
    const slice =
      bin === "head"
        ? lines.slice(0, 40)
        : bin === "tail"
          ? lines.slice(-40)
          : lines.slice(0, 400);
    return {
      ok: true,
      exitCode: 0,
      timedOut: false,
      durationMs: Date.now() - started,
      tier,
      stdout: `${redactSecrets(slice.join("\n"))}\n`,
      stderr: "",
      diagnostics: [],
    };
  }
  const targetArg = args.find((a) => !a.startsWith("-")) ?? ".";
  const safeTarget =
    targetArg === "." ? cwd : resolveSafeWorkspacePath(workspaceRoot, targetArg).absolutePath;
  const entries = readdirSync(safeTarget, { withFileTypes: true })
    .filter((d) => d.name !== ".git" && d.name !== "node_modules")
    .slice(0, 200)
    .map((d) => (d.isDirectory() ? `${d.name}/` : d.name));
  return {
    ok: true,
    exitCode: 0,
    timedOut: false,
    durationMs: Date.now() - started,
    tier,
    stdout: `${entries.join("\n")}\n`,
    stderr: "",
    diagnostics: [],
  };
}

export function parseDiagnostics(output: string): ParsedDiagnostic[] {
  const diags: ParsedDiagnostic[] = [];
  const seen = new Set<string>();
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    // Matches tsc format: src/foo.ts(14,15): error TS2724: ...
    const tscMatch = line.match(/^([^\s(:]+)\((\d+),(\d+)\):\s*(error|warning)\s+(TS\d+):\s*(.+)$/);
    if (tscMatch) {
      const key = `${tscMatch[1]}:${tscMatch[2]}:${tscMatch[3]}:${tscMatch[5]}`;
      if (!seen.has(key)) {
        seen.add(key);
        diags.push({
          file: tscMatch[1].replace(/\\/g, "/"),
          line: Number(tscMatch[2]),
          column: Number(tscMatch[3]),
          severity: tscMatch[4] === "warning" ? "warning" : "error",
          source: tscMatch[5],
          message: redactSecrets(tscMatch[6]),
        });
      }
      continue;
    }
    // Matches file:line:col message
    const genericMatch = line.match(/^((?:src|server|scripts)\/[^\s:]+):(\d+):(\d+)\s+(error|warning)\s+(.+)$/);
    if (genericMatch) {
      const key = `${genericMatch[1]}:${genericMatch[2]}:${genericMatch[3]}`;
      if (!seen.has(key)) {
        seen.add(key);
        diags.push({
          file: genericMatch[1],
          line: Number(genericMatch[2]),
          column: Number(genericMatch[3]),
          severity: genericMatch[4] === "warning" ? "warning" : "error",
          source: "runner",
          message: redactSecrets(genericMatch[5]),
        });
      }
    }
  }
  return diags.slice(0, 50);
}

export async function runRestrictedCommand(options: {
  workspaceRoot: string;
  command: string;
  relativeCwd?: string;
  approved?: boolean;
  approvalId?: string | null;
  userId?: string;
  sqlOverride?: SqlClient;
  timeoutMs?: number;
  signal?: AbortSignal;
  onChunk?: (channel: "stdout" | "stderr", chunk: string) => void;
}): Promise<RunnerResult> {
  const trimmed = options.command.trim();
  const verdict = classifyCommandWithAuthority(trimmed);

  if (verdict.tier === "blocked") {
    throw new CommandBlockedError(verdict.reason);
  }
  if (verdict.authorityLevel >= 3) {
    if (options.approvalId && options.userId) {
      const artifactHash = computeApprovalArtifactHash({
        command: trimmed,
        cwd: options.relativeCwd?.trim() || ".",
      });
      await requireApprovedArtifact(
        {
          approvalId: options.approvalId,
          userId: options.userId,
          artifactHash,
          source: "terminal",
        },
        options.sqlOverride,
      );
    } else if (!options.approved) {
      throw new CommandApprovalRequiredError(verdict.reason);
    }
  }

  let cwd = options.workspaceRoot;
  if (options.relativeCwd?.trim() && options.relativeCwd.trim() !== ".") {
    cwd = resolveSafeWorkspacePath(options.workspaceRoot, options.relativeCwd.trim()).absolutePath;
  }

  const tokens = splitCommandArgs(trimmed);
  if (tokens.length === 0) {
    throw new CommandBlockedError("Empty command.");
  }

  const injectionReason = containsShellMetacharacters(trimmed, tokens);
  if (injectionReason) {
    throw new CommandBlockedError(injectionReason);
  }

  const bin = tokens[0];
  const lowerBin = bin.toLowerCase();
  if (!ALLOWED_BINARIES.has(lowerBin)) {
    throw new CommandBlockedError(`Executable "${bin}" is outside the runner allowlist.`);
  }

  const args = tokens.slice(1);
  const timeoutMs = Math.max(1_000, Math.min(90_000, options.timeoutMs ?? 30_000));
  const started = Date.now();

  if (
    lowerBin === "dir" ||
    lowerBin === "ls" ||
    lowerBin === "pwd" ||
    lowerBin === "get-location" ||
    lowerBin === "echo" ||
    lowerBin === "cat" ||
    lowerBin === "get-content" ||
    lowerBin === "head" ||
    lowerBin === "tail"
  ) {
    const res = runBuiltinSafeInspect(lowerBin, args, cwd, options.workspaceRoot, started, verdict.tier);
    if (res.stdout) options.onChunk?.("stdout", res.stdout);
    return res;
  }

  const { spawnBin, spawnArgs, extraEnv } = resolveExecutableInvocation(
    bin,
    args,
    options.workspaceRoot,
  );

  return new Promise<RunnerResult>((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;

    const child = spawn(spawnBin, spawnArgs, {
      cwd,
      env: extraEnv ? { ...scrubbedChildEnv(), ...extraEnv } : scrubbedChildEnv(),
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });

    const killChild = () => {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
    };

    const timer = setTimeout(() => {
      timedOut = true;
      killChild();
    }, timeoutMs);

    const onAbort = () => killChild();
    options.signal?.addEventListener("abort", onAbort);

    const appendChunk = (channel: "stdout" | "stderr", buf: Buffer) => {
      const safeText = redactSecrets(buf.toString("utf8"));
      if (channel === "stdout") {
        if (stdout.length < MAX_OUTPUT_BYTES) stdout += safeText.slice(0, MAX_OUTPUT_BYTES - stdout.length);
      } else {
        if (stderr.length < MAX_OUTPUT_BYTES) stderr += safeText.slice(0, MAX_OUTPUT_BYTES - stderr.length);
      }
      options.onChunk?.(channel, safeText);
    };

    child.stdout?.on("data", (d: Buffer) => appendChunk("stdout", d));
    child.stderr?.on("data", (d: Buffer) => appendChunk("stderr", d));

    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      reject(new Error(redactSecrets(err.message)));
    });

    child.on("close", (exitCode) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      const diagnostics = parseDiagnostics(`${stdout}\n${stderr}`);
      resolve({
        ok: exitCode === 0 && !timedOut,
        exitCode,
        timedOut,
        durationMs: Date.now() - started,
        tier: verdict.tier,
        stdout,
        stderr,
        diagnostics,
      });
    });
  });
}

export const runIdeCommand = runRestrictedCommand;

export async function recordRunnerAudit(
  userId: string,
  command: string,
  tier: string,
  ok: boolean,
  sqlOverride?: SqlClient,
): Promise<void> {
  try {
    const sql = sqlOverride ?? (await (await import("@/lib/db")).getSql());
    await sql.query(
      `insert into ide_audit_logs (id, user_id, actor_type, actor_id, event_type, severity, summary, metadata)
       values ($1, $2, 'user', $2, 'runner.command', $3, $4, $5::jsonb)`,
      [
        `aud_${randomUUID()}`,
        userId,
        tier === "blocked" ? "critical" : tier === "approval_required" ? "warning" : "info",
        redactSecrets(command).slice(0, 300),
        JSON.stringify({ tier, ok }),
      ],
    );
  } catch {
    /* audit failure should never mask runner result */
  }
}
