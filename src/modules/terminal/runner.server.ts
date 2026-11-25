import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { SqlClient } from "../projects/projects.server.ts";
import { classifyCommand } from "../security/command-policy.ts";
import { resolveSafeWorkspacePath } from "../security/path-guard.ts";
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
  constructor(message: string) {
    super(message);
    this.name = "CommandApprovalRequiredError";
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

const WINDOWS_SHELL_BINARIES = new Set(["npm", "npx", "pnpm", "yarn", "dir"]);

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
  timeoutMs?: number;
  signal?: AbortSignal;
  onChunk?: (channel: "stdout" | "stderr", chunk: string) => void;
}): Promise<RunnerResult> {
  const trimmed = options.command.trim();
  const verdict = classifyCommand(trimmed);

  if (verdict.tier === "blocked") {
    throw new CommandBlockedError(verdict.reason);
  }
  if (verdict.tier === "approval_required" && !options.approved) {
    throw new CommandApprovalRequiredError(verdict.reason);
  }

  let cwd = options.workspaceRoot;
  if (options.relativeCwd?.trim() && options.relativeCwd.trim() !== ".") {
    cwd = resolveSafeWorkspacePath(options.workspaceRoot, options.relativeCwd.trim()).absolutePath;
  }

  // Only chained read/build segments (when already approved or safe) run clean single command argv
  const tokens = splitCommandArgs(trimmed);
  if (tokens.length === 0) {
    throw new CommandBlockedError("Empty command.");
  }

  const bin = tokens[0];
  const args = tokens.slice(1);
  const timeoutMs = Math.max(1_000, Math.min(90_000, options.timeoutMs ?? 30_000));
  const started = Date.now();

  const useWinCmd = process.platform === "win32" && WINDOWS_SHELL_BINARIES.has(bin.toLowerCase());
  const spawnBin = useWinCmd ? `${bin}.cmd` : bin;

  return new Promise<RunnerResult>((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;

    const child = spawn(spawnBin, args, {
      cwd,
      env: scrubbedChildEnv(),
      shell: useWinCmd,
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
