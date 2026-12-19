import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { relative } from "node:path";
import type { SqlClient } from "../projects/projects.server.ts";
import {
  computeApprovalArtifactHash,
  createApprovalRequest,
  requireApprovedArtifact,
} from "../security/approvals.server.ts";
import { classifyCommandWithAuthority } from "../security/command-policy.ts";
import { resolveSafeWorkspacePath } from "../security/path-guard.ts";
import { redactSecrets } from "../security/redact.ts";
import {
  CommandBlockedError,
  runRestrictedCommand,
  type RunnerResult,
} from "./runner.server.ts";

const MAX_RING_LINES = 500;
const TAB_IDLE_TTL_MS = 30 * 60_000;

export class TerminalSessionNotFoundError extends Error {
  readonly status = 404;
  constructor(message = "Terminal tab not found.") {
    super(message);
    this.name = "TerminalSessionNotFoundError";
  }
}

export class TerminalForbiddenError extends Error {
  readonly status = 403;
  constructor(message = "Forbidden: terminal tab belongs to another user.") {
    super(message);
    this.name = "TerminalForbiddenError";
  }
}

export class TerminalApprovalRequiredError extends Error {
  readonly status = 409;
  readonly approvalId: string;
  readonly artifactHash: string;
  readonly authorityLevel: number;

  constructor(
    message: string,
    approvalId: string,
    artifactHash: string,
    authorityLevel: number,
  ) {
    super(message);
    this.name = "TerminalApprovalRequiredError";
    this.approvalId = approvalId;
    this.artifactHash = artifactHash;
    this.authorityLevel = authorityLevel;
  }
}

export interface TerminalTabSummary {
  tabId: string;
  userId: string;
  projectId: string | null;
  title: string;
  cwd: string;
  relativeCwd: string;
  shell: string;
  status: "idle" | "running" | "closed";
  exitCode: number | null;
  lineCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface TerminalWriteResult {
  ok: boolean;
  buffered: boolean;
  executed: boolean;
  blocked?: boolean;
  requiresApproval?: boolean;
  approvalId?: string;
  artifactHash?: string;
  tier?: string;
  authorityLevel?: number;
  error?: string;
  cwd: string;
  relativeCwd: string;
}

export interface TerminalCommandExecutionResult {
  ok: boolean;
  tab: TerminalTabSummary;
  result: RunnerResult;
  requiresApproval?: boolean;
  status?: "pending_approval";
  approvalId?: string;
  artifactHash?: string;
  authorityLevel?: number;
  error?: string;
}

interface TerminalTabState {
  tabId: string;
  userId: string;
  projectId: string | null;
  workspaceRoot: string;
  title: string;
  cwd: string;
  relativeCwd: string;
  shell: string;
  status: "idle" | "running" | "closed";
  exitCode: number | null;
  child: ChildProcessWithoutNullStreams | null;
  lines: string[];
  partialLine: string;
  pendingStdin: string;
  createdAt: number;
  updatedAt: number;
}

interface GlobalTerminalManagerState {
  tabs: Map<string, TerminalTabState>;
  reaperTimer: ReturnType<typeof setInterval> | null;
  signalsRegistered: boolean;
}

const globalRef = globalThis as typeof globalThis & {
  __thryvexaTerminalManager__?: GlobalTerminalManagerState;
};

function getManagerState(): GlobalTerminalManagerState {
  if (!globalRef.__thryvexaTerminalManager__) {
    globalRef.__thryvexaTerminalManager__ = {
      tabs: new Map(),
      reaperTimer: null,
      signalsRegistered: false,
    };
  }
  const state = globalRef.__thryvexaTerminalManager__;
  if (!state.reaperTimer) {
    state.reaperTimer = setInterval(() => {
      const now = Date.now();
      for (const [id, tab] of state.tabs.entries()) {
        if (now - tab.updatedAt > TAB_IDLE_TTL_MS) {
          terminateTabChild(tab);
          tab.status = "closed";
          state.tabs.delete(id);
        }
      }
    }, 60_000);
    state.reaperTimer.unref?.();
  }
  if (!state.signalsRegistered && typeof process !== "undefined" && typeof process.once === "function") {
    state.signalsRegistered = true;
    const onSignal = () => {
      shutdownAllTerminalTabs();
    };
    process.once("SIGTERM", onSignal);
    process.once("SIGINT", onSignal);
  }
  return state;
}

function scrubbedTerminalEnv(): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue;
    if (
      /(?:API_KEY|SECRET|TOKEN|PASSWORD|DATABASE_URL|AUTH_|LD_PRELOAD|DYLD_INSERT_LIBRARIES|NODE_OPTIONS)/i.test(
        k,
      )
    ) {
      continue;
    }
    out[k] = v;
  }
  out.TERM = out.TERM || "xterm-256color";
  out.FORCE_COLOR = "1";
  return out;
}

function resolveShellBinary(): { bin: string; args: string[] } {
  if (process.platform === "win32") {
    return { bin: process.env.ComSpec?.trim() || "cmd.exe", args: ["/Q", "/D"] };
  }
  if (existsSync("/bin/sh")) {
    return { bin: "/bin/sh", args: [] };
  }
  return { bin: process.env.SHELL?.trim() || "sh", args: [] };
}

function appendRingOutput(tab: TerminalTabState, rawChunk: string): void {
  const safe = redactSecrets(rawChunk);
  const combined = tab.partialLine + safe;
  const split = combined.split(/\r?\n/);
  tab.partialLine = split.pop() ?? "";
  for (const line of split) {
    tab.lines.push(line);
  }
  if (tab.lines.length > MAX_RING_LINES) {
    tab.lines.splice(0, tab.lines.length - MAX_RING_LINES);
  }
  tab.updatedAt = Date.now();
}

function appendRingLine(tab: TerminalTabState, line: string): void {
  const safe = redactSecrets(line).replace(/\r?\n$/, "");
  for (const part of safe.split(/\r?\n/)) {
    tab.lines.push(part);
  }
  if (tab.lines.length > MAX_RING_LINES) {
    tab.lines.splice(0, tab.lines.length - MAX_RING_LINES);
  }
  tab.updatedAt = Date.now();
}

function terminateTabChild(tab: TerminalTabState): void {
  if (!tab.child) return;
  const child = tab.child;
  tab.child = null;
  try {
    child.stdin.end();
  } catch {
    /* ignore */
  }
  try {
    if (!child.killed) {
      child.kill("SIGTERM");
      const killTimer = setTimeout(() => {
        try {
          if (!child.killed) child.kill("SIGKILL");
        } catch {
          /* ignore */
        }
      }, 1000);
      killTimer.unref?.();
    }
  } catch {
    /* ignore */
  }
}

function toSummary(tab: TerminalTabState): TerminalTabSummary {
  const lineCount = tab.lines.length + (tab.partialLine ? 1 : 0);
  return {
    tabId: tab.tabId,
    userId: tab.userId,
    projectId: tab.projectId,
    title: tab.title,
    cwd: tab.cwd,
    relativeCwd: tab.relativeCwd,
    shell: tab.shell,
    status: tab.status,
    exitCode: tab.exitCode,
    lineCount,
    createdAt: new Date(tab.createdAt).toISOString(),
    updatedAt: new Date(tab.updatedAt).toISOString(),
  };
}

function requireOwnedTab(tabIdOrUserId: string, userIdOrTabId: string): TerminalTabState {
  const state = getManagerState();
  let tabId = tabIdOrUserId.trim();
  let userId = userIdOrTabId.trim();
  if (!state.tabs.has(tabId) && state.tabs.has(userId)) {
    tabId = userIdOrTabId.trim();
    userId = tabIdOrUserId.trim();
  }
  const tab = state.tabs.get(tabId);
  if (!tab) {
    throw new TerminalSessionNotFoundError();
  }
  if (tab.userId !== userId) {
    throw new TerminalForbiddenError();
  }
  return tab;
}

function spawnShellForTab(tab: TerminalTabState): void {
  const { bin, args } = resolveShellBinary();
  tab.shell = bin;
  const child = spawn(bin, args, {
    cwd: tab.cwd,
    env: scrubbedTerminalEnv(),
    shell: false,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  tab.child = child;
  tab.status = "running";

  child.stdout.on("data", (buf: Buffer) => {
    appendRingOutput(tab, buf.toString("utf8"));
  });
  child.stderr.on("data", (buf: Buffer) => {
    appendRingOutput(tab, buf.toString("utf8"));
  });
  child.on("error", (err) => {
    appendRingLine(tab, `[shell error] ${err.message}`);
    tab.status = "closed";
    tab.child = null;
  });
  child.on("close", (code) => {
    if (tab.partialLine) {
      tab.lines.push(tab.partialLine);
      tab.partialLine = "";
    }
    tab.exitCode = code;
    if (tab.child === child) {
      tab.child = null;
      tab.status = "closed";
    }
  });
}

function parseCdTarget(line: string): string | null {
  const trimmed = line.trim();
  const match = trimmed.match(/^(?:cd|Set-Location)\s+(.+)$/i);
  if (!match) return null;
  const rawArg = match[1].trim();
  if (
    (rawArg.startsWith('"') && rawArg.endsWith('"')) ||
    (rawArg.startsWith("'") && rawArg.endsWith("'"))
  ) {
    return rawArg.slice(1, -1);
  }
  return rawArg;
}

export function computeTerminalCommandArtifactHash(params: {
  tabId: string;
  cwd: string;
  command: string;
}): string {
  return computeApprovalArtifactHash({
    tabId: params.tabId,
    cwd: params.cwd,
    command: params.command.trim(),
  });
}

export function createTab(options: {
  userId: string;
  projectId?: string | null;
  workspaceRoot?: string;
  cwd?: string;
  title?: string;
  relativeCwd?: string;
  spawnShell?: boolean;
}): TerminalTabSummary {
  const state = getManagerState();
  const workspaceRoot = options.workspaceRoot ?? options.cwd ?? process.cwd();
  let cwd = workspaceRoot;
  let relCwd = ".";
  if (options.relativeCwd?.trim() && options.relativeCwd.trim() !== ".") {
    const safe = resolveSafeWorkspacePath(workspaceRoot, options.relativeCwd.trim());
    cwd = safe.absolutePath;
    relCwd = safe.relativePath;
  }

  const userTabCount = Array.from(state.tabs.values()).filter((t) => t.userId === options.userId).length;
  const tabId = `term_${randomUUID().slice(0, 12)}`;
  const now = Date.now();
  const tab: TerminalTabState = {
    tabId,
    userId: options.userId,
    projectId: options.projectId ?? null,
    workspaceRoot,
    title: options.title?.trim() || `Terminal ${userTabCount + 1}`,
    cwd,
    relativeCwd: relCwd,
    shell: "node-runner",
    status: "idle",
    exitCode: null,
    child: null,
    lines: [`[thryvexa-terminal] session ${tabId} ready (${relCwd})`],
    partialLine: "",
    pendingStdin: "",
    createdAt: now,
    updatedAt: now,
  };

  state.tabs.set(tabId, tab);
  if (options.spawnShell !== false) {
    spawnShellForTab(tab);
  }
  return toSummary(tab);
}

export function listTabs(userId: string): TerminalTabSummary[] {
  const state = getManagerState();
  return Array.from(state.tabs.values())
    .filter((t) => t.userId === userId)
    .sort((a, b) => a.createdAt - b.createdAt)
    .map(toSummary);
}

export function getTab(tabId: string, userId: string): TerminalTabSummary {
  const tab = requireOwnedTab(tabId, userId);
  return toSummary(tab);
}

export function readOutput(
  tabId: string,
  userId: string,
  options?: { limit?: number },
): { tab: TerminalTabSummary; lines: string[]; text: string } {
  const tab = requireOwnedTab(tabId, userId);
  const all = tab.partialLine ? [...tab.lines, tab.partialLine] : [...tab.lines];
  const limit = Math.min(MAX_RING_LINES, Math.max(1, Number(options?.limit) || MAX_RING_LINES));
  const lines = all.slice(-limit);
  return {
    tab: toSummary(tab),
    lines,
    text: lines.join("\n"),
  };
}

export function clearTabOutput(tabId: string, userId: string): TerminalTabSummary {
  const tab = requireOwnedTab(tabId, userId);
  tab.lines = [];
  tab.partialLine = "";
  tab.updatedAt = Date.now();
  return toSummary(tab);
}

export function closeTab(tabId: string, userId: string): { closed: true; tabId: string } {
  const tab = requireOwnedTab(tabId, userId);
  terminateTabChild(tab);
  tab.status = "closed";
  getManagerState().tabs.delete(tab.tabId);
  return { closed: true, tabId: tab.tabId };
}

export function shutdownAllTerminalTabs(): void {
  const state = globalRef.__thryvexaTerminalManager__;
  if (!state) return;
  for (const [id, tab] of state.tabs.entries()) {
    terminateTabChild(tab);
    tab.status = "closed";
    state.tabs.delete(id);
  }
  if (state.reaperTimer) {
    clearInterval(state.reaperTimer);
    state.reaperTimer = null;
  }
}

/**
 * Buffers `stdin` chunks until newline (`\n` or `\r`). Any completed line
 * classified as Level >= 3 by `command-policy.ts` is withheld from child `stdin`
 * and paused behind `approvals.server.ts` (`source: "terminal"`).
 */
export async function writeInput(options: {
  tabId: string;
  userId: string;
  input: string;
  approvalId?: string | null;
  sqlOverride?: SqlClient;
}): Promise<TerminalWriteResult> {
  const tab = requireOwnedTab(options.tabId, options.userId);
  if (tab.status === "closed") {
    throw new TerminalSessionNotFoundError("Terminal tab is closed.");
  }

  const rawInput = String(options.input ?? "");
  if (!rawInput) {
    return {
      ok: true,
      buffered: true,
      executed: false,
      cwd: tab.cwd,
      relativeCwd: tab.relativeCwd,
    };
  }

  // Allow Ctrl+C interrupt without executing new commands
  if (rawInput === "\x03") {
    tab.pendingStdin = "";
    if (tab.child && !tab.child.killed) {
      try {
        tab.child.stdin.write("\x03");
      } catch {
        /* ignore */
      }
    }
    tab.updatedAt = Date.now();
    return {
      ok: true,
      buffered: false,
      executed: false,
      cwd: tab.cwd,
      relativeCwd: tab.relativeCwd,
    };
  }

  tab.pendingStdin += rawInput;
  tab.updatedAt = Date.now();

  if (!/[\r\n]/.test(tab.pendingStdin)) {
    return {
      ok: true,
      buffered: true,
      executed: false,
      cwd: tab.cwd,
      relativeCwd: tab.relativeCwd,
    };
  }

  const segments = tab.pendingStdin.split(/\r\n|\n|\r/);
  tab.pendingStdin = segments.pop() ?? "";
  let executedAny = false;
  const eol = process.platform === "win32" ? "\r\n" : "\n";

  for (const rawLine of segments) {
    const line = rawLine.trim();
    if (!line) {
      if (tab.child && !tab.child.killed) {
        tab.child.stdin.write(eol);
      }
      continue;
    }

    // Handle workspace-confined directory change
    const cdTarget = parseCdTarget(line);
    if (cdTarget !== null) {
      const resolved =
        cdTarget === "."
          ? { absolutePath: tab.workspaceRoot, relativePath: "." }
          : resolveSafeWorkspacePath(tab.workspaceRoot, cdTarget);
      if (!existsSync(resolved.absolutePath)) {
        const msg = `cd: no such directory: ${resolved.relativePath}`;
        appendRingLine(tab, msg);
        return {
          ok: false,
          buffered: false,
          executed: false,
          error: msg,
          cwd: tab.cwd,
          relativeCwd: tab.relativeCwd,
        };
      }
      tab.cwd = resolved.absolutePath;
      tab.relativeCwd = resolved.relativePath;
      appendRingLine(tab, `$ cd ${resolved.relativePath}`);
      if (tab.child && !tab.child.killed) {
        const shellCd =
          process.platform === "win32"
            ? `cd /d "${resolved.absolutePath}"${eol}`
            : `cd "${resolved.absolutePath}"${eol}`;
        tab.child.stdin.write(shellCd);
      }
      executedAny = true;
      continue;
    }

    const verdict = classifyCommandWithAuthority(line);

    if (verdict.tier === "blocked") {
      appendRingLine(tab, `$ ${line}\n[policy: blocked (L${verdict.authorityLevel})] ${verdict.reason}`);
      return {
        ok: false,
        buffered: false,
        executed: false,
        blocked: true,
        tier: verdict.tier,
        authorityLevel: verdict.authorityLevel,
        error: verdict.reason,
        cwd: tab.cwd,
        relativeCwd: tab.relativeCwd,
      };
    }

    if (verdict.authorityLevel >= 3) {
      const artifactHash = computeTerminalCommandArtifactHash({
        tabId: tab.tabId,
        cwd: tab.cwd,
        command: line,
      });

      if (options.approvalId?.trim()) {
        await requireApprovedArtifact(
          {
            approvalId: options.approvalId.trim(),
            userId: options.userId,
            artifactHash,
            source: "terminal",
          },
          options.sqlOverride,
        );
      } else {
        const approval = await createApprovalRequest(
          {
            userId: options.userId,
            projectId: tab.projectId,
            source: "terminal",
            actionType: "command_execution",
            authorityLevel: verdict.authorityLevel,
            target: line,
            payloadPreview: `tabId: ${tab.tabId}\ncwd: ${tab.relativeCwd}\ncommand: ${line}`,
            artifactHash,
          },
          options.sqlOverride,
        );
        appendRingLine(
          tab,
          `$ ${line}\n[approval-required:${approval.id}] L${verdict.authorityLevel}: ${verdict.reason}`,
        );
        return {
          ok: false,
          buffered: false,
          executed: false,
          requiresApproval: true,
          approvalId: approval.id,
          artifactHash,
          tier: verdict.tier,
          authorityLevel: verdict.authorityLevel,
          error: verdict.reason,
          cwd: tab.cwd,
          relativeCwd: tab.relativeCwd,
        };
      }
    }

    appendRingLine(tab, `$ ${line}`);
    if (!tab.child || tab.child.killed) {
      spawnShellForTab(tab);
    }
    tab.child?.stdin.write(`${line}${eol}`);
    executedAny = true;
  }

  return {
    ok: true,
    buffered: tab.pendingStdin.length > 0,
    executed: executedAny,
    cwd: tab.cwd,
    relativeCwd: tab.relativeCwd,
  };
}

/**
 * Executes a single command inside a persistent terminal tab with HITL gating
 * for Level >= 3 commands, updating `cwd` and appending streamed output to the
 * tab's 500-line ANSI ring buffer.
 */
export async function executeTabCommand(options: {
  tabId: string;
  userId: string;
  command: string;
  approvalId?: string | null;
  approved?: boolean;
  timeoutMs?: number;
  sqlOverride?: SqlClient;
  sql?: SqlClient;
}): Promise<TerminalCommandExecutionResult> {
  const sql = options.sqlOverride ?? options.sql;
  const tab = requireOwnedTab(options.tabId, options.userId);
  if (tab.status === "closed") {
    throw new TerminalSessionNotFoundError("Terminal tab is closed.");
  }

  const trimmed = options.command.trim();
  if (!trimmed) {
    throw new CommandBlockedError("Command cannot be empty.");
  }

  const cdTarget = parseCdTarget(trimmed);
  if (cdTarget !== null) {
    const resolved =
      cdTarget === "."
        ? { absolutePath: tab.workspaceRoot, relativePath: "." }
        : resolveSafeWorkspacePath(tab.workspaceRoot, cdTarget);
    if (!existsSync(resolved.absolutePath)) {
      const msg = `cd: no such directory: ${resolved.relativePath}`;
      appendRingLine(tab, `$ ${trimmed}\n${msg}`);
      return {
        ok: false,
        tab: toSummary(tab),
        result: {
          ok: false,
          exitCode: 1,
          timedOut: false,
          durationMs: 0,
          tier: "safe_read",
          stdout: "",
          stderr: `${msg}\n`,
          diagnostics: [],
        },
      };
    }
    tab.cwd = resolved.absolutePath;
    tab.relativeCwd = resolved.relativePath;
    appendRingLine(tab, `$ cd ${resolved.relativePath}`);
    return {
      ok: true,
      tab: toSummary(tab),
      result: {
        ok: true,
        exitCode: 0,
        timedOut: false,
        durationMs: 0,
        tier: "safe_read",
        stdout: `${resolved.absolutePath}\n`,
        stderr: "",
        diagnostics: [],
      },
    };
  }

  const verdict = classifyCommandWithAuthority(trimmed);
  if (verdict.tier === "blocked") {
    appendRingLine(tab, `$ ${trimmed}\n[policy: blocked] ${verdict.reason}`);
    throw new CommandBlockedError(verdict.reason);
  }

  let approvalVerified = Boolean(options.approved);
  if (verdict.authorityLevel >= 3) {
    const artifactHash = computeTerminalCommandArtifactHash({
      tabId: tab.tabId,
      cwd: tab.cwd,
      command: trimmed,
    });
    if (options.approvalId?.trim()) {
      await requireApprovedArtifact(
        {
          approvalId: options.approvalId.trim(),
          userId: options.userId,
          artifactHash,
          source: "terminal",
        },
        sql,
      );
      approvalVerified = true;
    } else if (!approvalVerified) {
      const approval = await createApprovalRequest(
        {
          userId: options.userId,
          projectId: tab.projectId,
          source: "terminal",
          actionType: "command_execution",
          authorityLevel: verdict.authorityLevel,
          target: trimmed,
          payloadPreview: `tabId: ${tab.tabId}\ncwd: ${tab.relativeCwd}\ncommand: ${trimmed}`,
          artifactHash,
        },
        sql,
      );
      appendRingLine(
        tab,
        `$ ${trimmed}\n[approval-required:${approval.id}] L${verdict.authorityLevel}: ${verdict.reason}`,
      );
      return {
        ok: false,
        requiresApproval: true,
        status: "pending_approval",
        approvalId: approval.id,
        artifactHash,
        authorityLevel: verdict.authorityLevel,
        error: verdict.reason,
        tab: toSummary(tab),
        result: {
          ok: false,
          exitCode: null,
          timedOut: false,
          durationMs: 0,
          tier: verdict.tier,
          stdout: "",
          stderr: `[approval-required:${approval.id}] ${verdict.reason}\n`,
          diagnostics: [],
        },
      };
    }
  }

  appendRingLine(tab, `$ ${trimmed}`);
  const relCwd = relative(tab.workspaceRoot, tab.cwd).replace(/\\/g, "/") || ".";
  const result = await runRestrictedCommand({
    workspaceRoot: tab.workspaceRoot,
    command: trimmed,
    relativeCwd: relCwd,
    approved: approvalVerified,
    timeoutMs: options.timeoutMs,
    onChunk: (_channel, chunk) => {
      appendRingOutput(tab, chunk);
    },
  });

  if (!result.ok && result.exitCode !== 0) {
    appendRingLine(tab, `[exit ${String(result.exitCode)}]`);
  }

  return {
    ok: result.ok,
    tab: toSummary(tab),
    result,
  };
}
