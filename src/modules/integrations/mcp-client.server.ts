import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash } from "node:crypto";
import dns from "node:dns/promises";
import { existsSync } from "node:fs";
import net from "node:net";
import { isPrivateOrMetadataIp } from "../browser-tools/qa.server.ts";
import type { SqlClient } from "../projects/projects.server.ts";
import {
  computeApprovalArtifactHash,
  createApprovalRequest,
  requireApprovedArtifact,
} from "../security/approvals.server.ts";
import { redactSecrets, redactUnknown } from "../security/redact.ts";
import {
  McpApprovalRequiredError,
  McpNotFoundError,
  McpSecurityError,
  McpTransportError,
  McpValidationError,
  slugifyMcpServerName,
  type McpAgentToolSpec,
  type McpApprovalPolicy,
  type McpCallResult,
  type McpInspectResult,
  type McpListResult,
  type McpPromptDescriptor,
  type McpPromptGetResult,
  type McpPromptMessage,
  type McpResourceContent,
  type McpResourceDescriptor,
  type McpResourceReadResult,
  type McpServerTarget,
  type McpToolDescriptor,
} from "./mcp-types.ts";

export {
  McpApprovalRequiredError,
  McpNotFoundError,
  McpSecurityError,
  McpTransportError,
  McpValidationError,
  slugifyMcpServerName,
  type McpAgentToolSpec,
  type McpCallResult,
  type McpInspectResult,
  type McpListResult,
  type McpPromptDescriptor,
  type McpPromptGetResult,
  type McpResourceDescriptor,
  type McpResourceReadResult,
  type McpServerTarget,
  type McpToolDescriptor,
};

const MCP_PROTOCOL_VERSION = "2024-11-05";
const STDIO_IDLE_TTL_MS = 10 * 60_000;
const STDIO_REAPER_INTERVAL_MS = 60_000;
const STDIO_LOG_MAX_LINES = 200;
const RPC_TIMEOUT_MS = 15_000;

const SHELL_META_RE = /[;&|`$><!\n\r*?{}()[\]~]/;
const SCRUBBED_ENV_KEYS = new Set([
  "LD_PRELOAD",
  "DYLD_INSERT_LIBRARIES",
  "DYLD_LIBRARY_PATH",
  "NODE_OPTIONS",
  "BASH_ENV",
  "ENV",
  "THRYVEXA_VAULT_SECRET",
  "BETTER_AUTH_SECRET",
  "DATABASE_URL",
]);
const BLOCKED_USER_ENV_KEYS = new Set([
  "LD_PRELOAD",
  "DYLD_INSERT_LIBRARIES",
  "DYLD_LIBRARY_PATH",
  "NODE_OPTIONS",
]);

function stripBrackets(hostname: string): string {
  return hostname.replace(/^\[(.*)\]$/, "$1").toLowerCase();
}

/**
 * Checks specifically for link-local and cloud metadata IPs (`169.254.0.0/16` and `fe80::/10`,
 * plus IPv4-mapped IPv6 `::ffff:169.254.x.x` and unspecified `0.0.0.0` / `::`).
 * These are ALWAYS blocked even when `allowLocalhost === true`.
 */
export function isAlwaysBlockedLinkLocalOrMetadataIp(rawIp: string): boolean {
  const ip = stripBrackets(rawIp);
  if (!ip) return true;

  const v4Match = ip.match(/^(?:::ffff:)?(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/i);
  if (v4Match) {
    const a = Number(v4Match[1]);
    const b = Number(v4Match[2]);
    if (a === 169 && b === 254) return true;
    if (a === 0 && b === 0 && Number(v4Match[3]) === 0 && Number(v4Match[4]) === 0) return true;
    return false;
  }

  if (ip === "::") return true;
  // IPv6 fe80::/10 covers fe80..febf in the first 16-bit hextet
  const firstHextetMatch = ip.match(/^([0-9a-f]{1,4}):/i);
  if (firstHextetMatch) {
    const first = Number.parseInt(firstHextetMatch[1], 16);
    if ((first & 0xffc0) === 0xfe80) return true;
  }
  return false;
}

export async function validateMcpEndpointUrl(
  rawUrl: string,
  options?: { allowLocalhost?: boolean },
): Promise<string> {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 500) {
    throw new McpSecurityError("MCP endpoint URL must be between 1 and 500 characters.");
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new McpSecurityError("Invalid MCP endpoint URL.");
  }

  if (parsed.username || parsed.password) {
    throw new McpSecurityError("MCP server URLs must not include embedded credentials.");
  }

  const proto = parsed.protocol.toLowerCase();
  if (proto !== "https:" && proto !== "http:") {
    throw new McpSecurityError("MCP server connections only support https:// (or http:// when local access is enabled).");
  }

  const host = stripBrackets(parsed.hostname);
  if (
    !host ||
    host === "metadata.google.internal" ||
    host === "metadata" ||
    host === "0.0.0.0" ||
    host === "::"
  ) {
    throw new McpSecurityError(`Blocked restricted MCP host "${parsed.hostname}".`);
  }

  if (net.isIP(host)) {
    if (isAlwaysBlockedLinkLocalOrMetadataIp(host)) {
      throw new McpSecurityError(`Blocked link-local or metadata MCP IP "${host}".`);
    }
    if (isPrivateOrMetadataIp(host)) {
      if (!options?.allowLocalhost) {
        throw new McpSecurityError(`Blocked private or loopback MCP IP "${host}".`);
      }
      return parsed.toString();
    }
    if (proto !== "https:") {
      throw new McpSecurityError(
        "MCP server connections require public https:// URLs (or enable allowLocalhost for local loopback/private testing).",
      );
    }
    return parsed.toString();
  }

  const isLocalName =
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal");

  if (isLocalName && !options?.allowLocalhost) {
    throw new McpSecurityError(`Blocked restricted MCP host "${parsed.hostname}".`);
  }

  if (proto !== "https:" && !options?.allowLocalhost) {
    throw new McpSecurityError(
      "MCP server connections require public https:// URLs (or enable allowLocalhost for local loopback).",
    );
  }

  if (isLocalName && options?.allowLocalhost) {
    return parsed.toString();
  }

  try {
    const records = await dns.lookup(host, { all: true });
    if (records.length === 0) {
      throw new McpSecurityError(`MCP host "${host}" did not resolve to any IP address.`);
    }
    if (records.some((r) => isAlwaysBlockedLinkLocalOrMetadataIp(r.address))) {
      throw new McpSecurityError(`MCP host "${host}" resolved to a blocked link-local or metadata IP address.`);
    }
    if (records.some((r) => isPrivateOrMetadataIp(r.address))) {
      if (!options?.allowLocalhost) {
        throw new McpSecurityError(`MCP host "${host}" resolved to a private or loopback IP address.`);
      }
      return parsed.toString();
    }
    if (proto !== "https:") {
      throw new McpSecurityError("Public MCP endpoints must use https://.");
    }
  } catch (err) {
    if (err instanceof McpSecurityError) throw err;
    throw new McpSecurityError(`Could not verify DNS resolution for MCP host "${host}".`);
  }

  return parsed.toString();
}

export async function validateMcpHttpsUrl(
  rawUrl: string,
  options?: { allowLocalhost?: boolean },
): Promise<string> {
  return validateMcpEndpointUrl(rawUrl, options);
}

export function validateStdioCommand(command: string, args: string[] = []): { command: string; args: string[] } {
  const cleanCmd = command.trim();
  if (!cleanCmd || cleanCmd.length > 300) {
    throw new McpSecurityError("MCP stdio command must be between 1 and 300 characters.");
  }
  if (cleanCmd.includes("\0") || SHELL_META_RE.test(cleanCmd)) {
    throw new McpSecurityError("MCP stdio command contains forbidden shell metacharacters.");
  }
  if (/\s/.test(cleanCmd) && !existsSync(cleanCmd)) {
    throw new McpSecurityError(
      "MCP stdio command must be a bare executable name or valid binary path without inline arguments.",
    );
  }
  const cleanArgs: string[] = [];
  for (const arg of args) {
    if (typeof arg !== "string" || arg.includes("\0")) {
      throw new McpSecurityError("MCP stdio arguments contain invalid characters.");
    }
    cleanArgs.push(arg);
  }
  return { command: cleanCmd, args: cleanArgs };
}

function buildScrubbedStdioEnv(userEnv?: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue;
    if (SCRUBBED_ENV_KEYS.has(k.toUpperCase())) continue;
    out[k] = v;
  }
  if (userEnv) {
    for (const [k, v] of Object.entries(userEnv)) {
      if (!k || k.includes("\0") || v.includes("\0")) continue;
      if (BLOCKED_USER_ENV_KEYS.has(k.toUpperCase())) continue;
      out[k] = v;
    }
  }
  return out;
}

export function computeMcpConfigHash(target: McpServerTarget): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        transport: target.transport,
        command: target.command ?? null,
        args: target.args ?? [],
        url: target.url ?? null,
        allowLocalhost: Boolean(target.allowLocalhost),
        headers: target.headers ?? {},
        env: target.env ?? {},
        token: target.token ?? "",
      }),
    )
    .digest("hex")
    .slice(0, 24);
}

// ── Stdio Process Pool ────────────────────────────────────────────────────────

interface PendingRpc {
  resolve: (value: Record<string, unknown>) => void;
  reject: (reason: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface StdioPoolEntry {
  key: string;
  userId: string;
  serverId: string;
  configHash: string;
  child: ChildProcessWithoutNullStreams;
  initialized: boolean;
  initPromise: Promise<void> | null;
  protocolVersion?: string;
  serverInfo?: { name?: string; version?: string };
  capabilities?: Record<string, unknown>;
  stderrLines: string[];
  stdoutBuffer: string;
  stderrBuffer: string;
  pending: Map<number | string, PendingRpc>;
  nextId: number;
  lastUsedAt: number;
  closed: boolean;
}

interface GlobalStdioPoolState {
  entries: Map<string, StdioPoolEntry>;
  lastLogsByServer: Map<string, string[]>;
  reaperTimer: ReturnType<typeof setInterval> | null;
  signalsRegistered: boolean;
}

const globalRef = globalThis as typeof globalThis & {
  __thryvexaMcpStdioPoolState__?: GlobalStdioPoolState;
};

function getStdioPoolState(): GlobalStdioPoolState {
  if (!globalRef.__thryvexaMcpStdioPoolState__) {
    globalRef.__thryvexaMcpStdioPoolState__ = {
      entries: new Map(),
      lastLogsByServer: new Map(),
      reaperTimer: null,
      signalsRegistered: false,
    };
  }
  const state = globalRef.__thryvexaMcpStdioPoolState__;
  if (!state.reaperTimer) {
    state.reaperTimer = setInterval(() => {
      const now = Date.now();
      for (const [key, entry] of state.entries.entries()) {
        if (now - entry.lastUsedAt > STDIO_IDLE_TTL_MS) {
          closeStdioEntry(entry, "MCP stdio process closed due to 10-minute idle timeout.");
          state.entries.delete(key);
        }
      }
    }, STDIO_REAPER_INTERVAL_MS);
    state.reaperTimer.unref?.();
  }
  if (!state.signalsRegistered && typeof process !== "undefined" && typeof process.once === "function") {
    state.signalsRegistered = true;
    const onSignal = () => {
      shutdownAllMcpProcesses();
    };
    process.once("SIGTERM", onSignal);
    process.once("SIGINT", onSignal);
  }
  return state;
}

function appendLogLine(entry: StdioPoolEntry, rawLine: string) {
  const line = redactSecrets(rawLine.replace(/\r$/, ""));
  if (!line.trim()) return;
  entry.stderrLines.push(line);
  if (entry.stderrLines.length > STDIO_LOG_MAX_LINES) {
    entry.stderrLines.splice(0, entry.stderrLines.length - STDIO_LOG_MAX_LINES);
  }
  const serverKey = `${entry.userId}:${entry.serverId}`;
  getStdioPoolState().lastLogsByServer.set(serverKey, [...entry.stderrLines]);
}

function closeStdioEntry(entry: StdioPoolEntry, reason: string) {
  if (entry.closed) return;
  entry.closed = true;
  if (entry.stderrBuffer.trim()) {
    appendLogLine(entry, entry.stderrBuffer);
    entry.stderrBuffer = "";
  }
  for (const [id, pending] of entry.pending.entries()) {
    clearTimeout(pending.timer);
    pending.reject(new McpTransportError(reason));
    entry.pending.delete(id);
  }
  try {
    entry.child.stdin.end();
  } catch {
    /* ignore */
  }
  try {
    if (!entry.child.killed) {
      entry.child.kill("SIGTERM");
      const killTimer = setTimeout(() => {
        try {
          if (!entry.child.killed) entry.child.kill("SIGKILL");
        } catch {
          /* ignore */
        }
      }, 1500);
      killTimer.unref?.();
    }
  } catch {
    /* ignore */
  }
}

export function evictMcpStdioProcessesForServer(userId: string, serverId: string): number {
  const state = getStdioPoolState();
  let evicted = 0;
  const prefix = `${userId}:${serverId}:`;
  for (const [key, entry] of state.entries.entries()) {
    if (key.startsWith(prefix)) {
      closeStdioEntry(entry, "MCP server configuration updated or removed.");
      state.entries.delete(key);
      evicted += 1;
    }
  }
  return evicted;
}

export function shutdownAllMcpProcesses(): void {
  const state = globalRef.__thryvexaMcpStdioPoolState__;
  if (!state) return;
  for (const [key, entry] of state.entries.entries()) {
    closeStdioEntry(entry, "MCP runtime shutting down.");
    state.entries.delete(key);
  }
  if (state.reaperTimer) {
    clearInterval(state.reaperTimer);
    state.reaperTimer = null;
  }
}

export function getMcpServerLogs(userId: string, serverId: string): string[] {
  const state = getStdioPoolState();
  const prefix = `${userId}:${serverId}:`;
  for (const [key, entry] of state.entries.entries()) {
    if (key.startsWith(prefix)) {
      return [...entry.stderrLines];
    }
  }
  return [...(state.lastLogsByServer.get(`${userId}:${serverId}`) ?? [])];
}

export function getMcpStdioPoolSize(): number {
  return getStdioPoolState().entries.size;
}

async function acquireStdioEntry(target: McpServerTarget): Promise<StdioPoolEntry> {
  if (process.env.VERCEL === "1") {
    throw new McpTransportError(
      "stdio MCP transport requires THRYVEXA Desktop or a Node runtime; use SSE or Streamable HTTP on serverless.",
    );
  }

  const { command, args } = validateStdioCommand(target.command ?? "", target.args ?? []);
  const userId = target.userId || "__anon__";
  const serverId = target.id || command;
  const configHash = target.configHash || computeMcpConfigHash(target);
  const key = `${userId}:${serverId}:${configHash}`;
  const state = getStdioPoolState();

  const existing = state.entries.get(key);
  if (existing && !existing.closed && existing.child.exitCode === null) {
    existing.lastUsedAt = Date.now();
    if (existing.initPromise) await existing.initPromise;
    return existing;
  }
  if (existing) {
    state.entries.delete(key);
  }

  // Evict stale configHashes for same (userId, serverId)
  evictMcpStdioProcessesForServer(userId, serverId);

  const env = buildScrubbedStdioEnv(target.env);
  const child = spawn(command, args, {
    shell: false,
    stdio: ["pipe", "pipe", "pipe"],
    env,
    windowsHide: true,
  });

  const entry: StdioPoolEntry = {
    key,
    userId,
    serverId,
    configHash,
    child,
    initialized: false,
    initPromise: null,
    stderrLines: [],
    stdoutBuffer: "",
    stderrBuffer: "",
    pending: new Map(),
    nextId: 1,
    lastUsedAt: Date.now(),
    closed: false,
  };
  state.entries.set(key, entry);

  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    entry.stdoutBuffer += chunk;
    while (entry.stdoutBuffer.includes("\n")) {
      const idx = entry.stdoutBuffer.indexOf("\n");
      const rawLine = entry.stdoutBuffer.slice(0, idx).replace(/\r$/, "").trim();
      entry.stdoutBuffer = entry.stdoutBuffer.slice(idx + 1);
      if (!rawLine) continue;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(rawLine) as Record<string, unknown>;
      } catch {
        appendLogLine(entry, `[stdout non-json] ${rawLine.slice(0, 300)}`);
        continue;
      }
      const id = msg.id;
      if (id !== undefined && id !== null && (typeof id === "number" || typeof id === "string")) {
        const pending = entry.pending.get(id);
        if (pending) {
          entry.pending.delete(id);
          clearTimeout(pending.timer);
          pending.resolve(msg);
        }
      }
    }
  });

  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    entry.stderrBuffer += chunk;
    while (entry.stderrBuffer.includes("\n")) {
      const idx = entry.stderrBuffer.indexOf("\n");
      const line = entry.stderrBuffer.slice(0, idx);
      entry.stderrBuffer = entry.stderrBuffer.slice(idx + 1);
      appendLogLine(entry, line);
    }
  });

  child.on("error", (err) => {
    appendLogLine(entry, `[spawn error] ${err.message}`);
    closeStdioEntry(entry, redactSecrets(`MCP stdio process error: ${err.message}`));
    state.entries.delete(key);
  });

  child.on("exit", (code, signal) => {
    const tail = entry.stderrLines.slice(-3).join(" | ");
    const msg = `MCP stdio process exited (code=${code ?? "null"}, signal=${signal ?? "null"})${tail ? `: ${tail}` : ""}`;
    closeStdioEntry(entry, redactSecrets(msg));
    state.entries.delete(key);
  });

  entry.initPromise = (async () => {
    const initResp = await sendStdioRpc(entry, "initialize", {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "thryvexa-ide", version: "1.0.0" },
    });
    if (initResp.error) {
      const errObj = initResp.error as { message?: string };
      throw new McpTransportError(redactSecrets(errObj.message || "MCP stdio initialize failed."));
    }
    const result = (initResp.result ?? {}) as {
      protocolVersion?: string;
      serverInfo?: { name?: string; version?: string };
      capabilities?: Record<string, unknown>;
    };
    entry.protocolVersion = result.protocolVersion;
    entry.serverInfo = result.serverInfo;
    entry.capabilities = result.capabilities;
    entry.initialized = true;
    sendStdioNotification(entry, "notifications/initialized");
  })().catch((err) => {
    closeStdioEntry(entry, err instanceof Error ? err.message : "MCP stdio initialization failed.");
    state.entries.delete(key);
    throw err;
  });

  await entry.initPromise;
  return entry;
}

function sendStdioNotification(entry: StdioPoolEntry, method: string, params?: Record<string, unknown>) {
  if (entry.closed || entry.child.exitCode !== null) return;
  const payload = JSON.stringify({
    jsonrpc: "2.0",
    method,
    ...(params !== undefined ? { params } : {}),
  });
  entry.child.stdin.write(`${payload}\n`);
}

function sendStdioRpc(
  entry: StdioPoolEntry,
  method: string,
  params: Record<string, unknown> = {},
  timeoutMs = RPC_TIMEOUT_MS,
): Promise<Record<string, unknown>> {
  if (entry.closed || entry.child.exitCode !== null) {
    return Promise.reject(new McpTransportError("MCP stdio process is not running."));
  }
  const id = entry.nextId++;
  entry.lastUsedAt = Date.now();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      entry.pending.delete(id);
      reject(new McpTransportError(`MCP stdio request "${method}" timed out after ${timeoutMs}ms.`));
    }, timeoutMs);

    entry.pending.set(id, { resolve, reject, timer });
    const line = JSON.stringify({ jsonrpc: "2.0", id, method, params });
    try {
      entry.child.stdin.write(`${line}\n`);
    } catch (err) {
      clearTimeout(timer);
      entry.pending.delete(id);
      reject(new McpTransportError(redactSecrets(err instanceof Error ? err.message : "Failed writing to stdio stdin.")));
    }
  });
}

// ── Shared HTTP & SSE Parsing Helpers ─────────────────────────────────────────

function buildMcpHttpHeaders(
  target: Pick<McpServerTarget, "headers" | "token">,
  extra: Record<string, string> = {},
): Record<string, string> {
  const out: Record<string, string> = {};
  if (target.headers) {
    for (const [k, v] of Object.entries(target.headers)) {
      if (!k.trim()) continue;
      out[k.toLowerCase()] = v;
    }
  }
  if (target.token?.trim() && !out.authorization) {
    out.authorization = `Bearer ${target.token.trim()}`;
  }
  for (const [k, v] of Object.entries(extra)) {
    out[k.toLowerCase()] = v;
  }
  return out;
}

interface ParsedSseEvent {
  event: string;
  data: string;
}

function parseSseFramesFromBuffer(buffer: string): { events: ParsedSseEvent[]; rest: string } {
  const normalized = buffer.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const blocks = normalized.split("\n\n");
  const rest = blocks.pop() ?? "";
  const events: ParsedSseEvent[] = [];

  for (const block of blocks) {
    if (!block.trim()) continue;
    let eventName = "message";
    const dataLines: string[] = [];
    for (const line of block.split("\n")) {
      if (!line || line.startsWith(":")) continue;
      const colonIdx = line.indexOf(":");
      const field = colonIdx === -1 ? line : line.slice(0, colonIdx);
      const rawVal = colonIdx === -1 ? "" : line.slice(colonIdx + 1);
      const value = rawVal.startsWith(" ") ? rawVal.slice(1) : rawVal;
      if (field === "event") {
        eventName = value || "message";
      } else if (field === "data") {
        dataLines.push(value);
      }
    }
    if (dataLines.length > 0) {
      events.push({ event: eventName, data: dataLines.join("\n") });
    }
  }
  return { events, rest };
}

function extractRpcMessageFromSseText(
  rawText: string,
  expectedId?: number | string,
): Record<string, unknown> | null {
  const { events } = parseSseFramesFromBuffer(`${rawText}\n\n`);
  let fallback: Record<string, unknown> | null = null;
  for (const ev of events) {
    try {
      const parsed = JSON.parse(ev.data) as Record<string, unknown>;
      if (expectedId !== undefined && parsed.id === expectedId) {
        return parsed;
      }
      if (!fallback && (parsed.result !== undefined || parsed.error !== undefined)) {
        fallback = parsed;
      }
    } catch {
      /* ignore non-json SSE comment/ping frames */
    }
  }
  return fallback;
}

// ── Streamable HTTP Transport ─────────────────────────────────────────────────

async function postStreamableHttpRpc(
  url: string,
  payload: Record<string, unknown>,
  target: McpServerTarget,
  sessionId?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{
  ok: boolean;
  status: number;
  sessionId?: string;
  result?: Record<string, unknown>;
  error?: string;
}> {
  const headers = buildMcpHttpHeaders(target, {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    ...(sessionId?.trim() ? { "mcp-session-id": sessionId.trim() } : {}),
  });

  const res = await fetchImpl(url, {
    method: "POST",
    redirect: "manual",
    signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
    headers,
    body: JSON.stringify(payload),
  });

  if (res.status >= 300 && res.status < 400) {
    return {
      ok: false,
      status: res.status,
      error: "MCP endpoint attempted a redirect (blocked for SSRF safety).",
    };
  }
  if (res.status === 401 || res.status === 403) {
    return { ok: false, status: res.status, error: `MCP authentication rejected (${res.status}).` };
  }

  const nextSession = res.headers.get("mcp-session-id") ?? sessionId;
  const contentType = (res.headers.get("content-type") ?? "").toLowerCase();

  if (payload.id === undefined) {
    // Notification
    await res.body?.cancel().catch(() => undefined);
    return { ok: res.ok || res.status === 202 || res.status === 204, status: res.status, sessionId: nextSession };
  }

  if (!res.ok) {
    const rawErr = await res.text().catch(() => "");
    return {
      ok: false,
      status: res.status,
      sessionId: nextSession,
      error: redactSecrets(rawErr.slice(0, 240)) || `MCP HTTP ${res.status}`,
    };
  }

  // Streamable HTTP SSE frame reading
  if (contentType.includes("text/event-stream") && res.body) {
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (value) {
          buf += decoder.decode(value, { stream: !done });
          const parsed = parseSseFramesFromBuffer(buf);
          buf = parsed.rest;
          for (const ev of parsed.events) {
            try {
              const json = JSON.parse(ev.data) as Record<string, unknown>;
              if (json.id === payload.id || json.result !== undefined || json.error !== undefined) {
                await reader.cancel().catch(() => undefined);
                if (json.error && !json.result) {
                  const errMsg = (json.error as { message?: string }).message || "MCP RPC returned an error.";
                  return {
                    ok: false,
                    status: res.status,
                    sessionId: nextSession,
                    error: redactSecrets(errMsg),
                  };
                }
                return {
                  ok: true,
                  status: res.status,
                  sessionId: nextSession,
                  result: (json.result as Record<string, unknown>) ?? {},
                };
              }
            } catch {
              /* continue reading SSE frames */
            }
          }
        }
        if (done) break;
      }
    } finally {
      reader.releaseLock();
    }
    const trailing = extractRpcMessageFromSseText(buf, payload.id as number | string);
    if (trailing) {
      if (trailing.error && !trailing.result) {
        return {
          ok: false,
          status: res.status,
          sessionId: nextSession,
          error: redactSecrets((trailing.error as { message?: string }).message || "MCP RPC returned an error."),
        };
      }
      return {
        ok: true,
        status: res.status,
        sessionId: nextSession,
        result: (trailing.result as Record<string, unknown>) ?? {},
      };
    }
    return { ok: false, status: res.status, sessionId: nextSession, error: "MCP SSE stream closed without response." };
  }

  const rawText = await res.text().catch(() => "");
  if (rawText.trimStart().startsWith("event:") || rawText.trimStart().startsWith("data:")) {
    const parsedSse = extractRpcMessageFromSseText(rawText, payload.id as number | string);
    if (parsedSse) {
      if (parsedSse.error && !parsedSse.result) {
        return {
          ok: false,
          status: res.status,
          sessionId: nextSession,
          error: redactSecrets((parsedSse.error as { message?: string }).message || "MCP RPC returned an error."),
        };
      }
      return {
        ok: true,
        status: res.status,
        sessionId: nextSession,
        result: (parsedSse.result as Record<string, unknown>) ?? {},
      };
    }
  }

  try {
    const parsed = JSON.parse(rawText) as {
      result?: Record<string, unknown>;
      error?: { message?: string };
    };
    if (parsed.error && !parsed.result) {
      return {
        ok: false,
        status: res.status,
        sessionId: nextSession,
        error: redactSecrets(parsed.error.message || "MCP RPC returned an error."),
      };
    }
    return {
      ok: true,
      status: res.status,
      sessionId: nextSession,
      result: parsed.result ?? {},
    };
  } catch {
    return { ok: false, status: res.status, sessionId: nextSession, error: "MCP server returned non-JSON payload." };
  }
}

// ── Legacy HTTP + SSE Transport ───────────────────────────────────────────────

class SseMcpSession {
  private readonly target: McpServerTarget;
  private readonly sseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly abortController = new AbortController();
  private postEndpoint: string | null = null;
  private endpointResolve: ((url: string) => void) | null = null;
  private endpointReject: ((err: Error) => void) | null = null;
  private readonly pending = new Map<
    number | string,
    { resolve: (msg: Record<string, unknown>) => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> }
  >();
  private nextId = 1;
  private closed = false;

  constructor(sseUrl: string, target: McpServerTarget, fetchImpl: typeof fetch = fetch) {
    this.sseUrl = sseUrl;
    this.target = target;
    this.fetchImpl = fetchImpl;
  }

  async connect(): Promise<void> {
    const headers = buildMcpHttpHeaders(this.target, {
      accept: "text/event-stream",
      "cache-control": "no-cache",
    });

    const endpointPromise = new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new McpTransportError("Timed out waiting for MCP SSE 'endpoint' event."));
      }, RPC_TIMEOUT_MS);
      this.endpointResolve = (url) => {
        clearTimeout(timer);
        resolve(url);
      };
      this.endpointReject = (err) => {
        clearTimeout(timer);
        reject(err);
      };
    });

    const res = await this.fetchImpl(this.sseUrl, {
      method: "GET",
      redirect: "manual",
      headers,
      signal: this.abortController.signal,
    });

    if (res.status >= 300 && res.status < 400) {
      throw new McpSecurityError("MCP SSE endpoint attempted a redirect (blocked for SSRF safety).");
    }
    if (res.status === 401 || res.status === 403) {
      throw new McpTransportError(`MCP SSE authentication rejected (${res.status}).`);
    }
    if (!res.ok || !res.body) {
      throw new McpTransportError(`MCP SSE connection failed (HTTP ${res.status}).`);
    }

    void this.pumpStream(res.body);
    const rawEndpoint = await endpointPromise;
    const resolved = new URL(rawEndpoint, this.sseUrl).toString();
    this.postEndpoint = await validateMcpEndpointUrl(resolved, {
      allowLocalhost: this.target.allowLocalhost,
    });
  }

  private async pumpStream(body: ReadableStream<Uint8Array>): Promise<void> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      while (!this.closed) {
        const { done, value } = await reader.read();
        if (value) {
          buffer += decoder.decode(value, { stream: !done });
          const parsed = parseSseFramesFromBuffer(buffer);
          buffer = parsed.rest;
          for (const ev of parsed.events) {
            this.handleEvent(ev);
          }
        }
        if (done) break;
      }
      if (!this.closed) {
        this.failAll(new McpTransportError("MCP SSE stream closed by remote server."));
      }
    } catch (err) {
      if (!this.closed) {
        this.failAll(
          err instanceof Error ? err : new McpTransportError("MCP SSE stream failed unexpectedly."),
        );
      }
    } finally {
      try {
        reader.releaseLock();
      } catch {
        /* ignore */
      }
    }
  }

  private handleEvent(ev: ParsedSseEvent): void {
    if (ev.event === "endpoint") {
      const endpointPath = ev.data.trim();
      if (endpointPath && this.endpointResolve) {
        const resolve = this.endpointResolve;
        this.endpointResolve = null;
        this.endpointReject = null;
        resolve(endpointPath);
      }
      return;
    }

    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(ev.data) as Record<string, unknown>;
    } catch {
      return;
    }

    const id = msg.id;
    if (id !== undefined && id !== null && (typeof id === "number" || typeof id === "string")) {
      const pending = this.pending.get(id);
      if (pending) {
        this.pending.delete(id);
        clearTimeout(pending.timer);
        pending.resolve(msg);
      }
    }
  }

  private failAll(err: Error): void {
    if (this.endpointReject) {
      const rej = this.endpointReject;
      this.endpointResolve = null;
      this.endpointReject = null;
      rej(err);
    }
    for (const [id, p] of this.pending.entries()) {
      clearTimeout(p.timer);
      p.reject(err);
      this.pending.delete(id);
    }
  }

  async request(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    if (!this.postEndpoint) {
      throw new McpTransportError("MCP SSE POST endpoint is not initialized.");
    }
    const id = this.nextId++;
    const payload = { jsonrpc: "2.0", id, method, params };
    const headers = buildMcpHttpHeaders(this.target, {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    });

    const waitPromise = new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new McpTransportError(`MCP SSE request "${method}" timed out.`));
      }, RPC_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
    });

    const res = await this.fetchImpl(this.postEndpoint, {
      method: "POST",
      redirect: "manual",
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
    });

    if (res.status >= 300 && res.status < 400) {
      this.pending.get(id)?.reject(new McpSecurityError("MCP SSE POST attempted a redirect."));
      throw new McpSecurityError("MCP SSE POST attempted a redirect (blocked for SSRF safety).");
    }
    if (!res.ok && res.status !== 202) {
      const errText = await res.text().catch(() => "");
      const pending = this.pending.get(id);
      if (pending) {
        clearTimeout(pending.timer);
        this.pending.delete(id);
      }
      throw new McpTransportError(redactSecrets(errText.slice(0, 200)) || `MCP SSE POST returned HTTP ${res.status}.`);
    }

    const ct = (res.headers.get("content-type") ?? "").toLowerCase();
    if (ct.includes("application/json")) {
      const jsonText = await res.text().catch(() => "");
      if (jsonText.trim()) {
        try {
          const direct = JSON.parse(jsonText) as Record<string, unknown>;
          if (direct.id === id || direct.result !== undefined || direct.error !== undefined) {
            const pending = this.pending.get(id);
            if (pending) {
              clearTimeout(pending.timer);
              this.pending.delete(id);
            }
            return direct;
          }
        } catch {
          /* wait for SSE event */
        }
      }
    } else {
      await res.body?.cancel().catch(() => undefined);
    }

    return waitPromise;
  }

  async notify(method: string, params?: Record<string, unknown>): Promise<void> {
    if (!this.postEndpoint) return;
    const headers = buildMcpHttpHeaders(this.target, {
      "content-type": "application/json",
    });
    const res = await this.fetchImpl(this.postEndpoint, {
      method: "POST",
      redirect: "manual",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        method,
        ...(params !== undefined ? { params } : {}),
      }),
      signal: AbortSignal.timeout(8_000),
    }).catch(() => null);
    await res?.body?.cancel().catch(() => undefined);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.abortController.abort();
    this.failAll(new McpTransportError("MCP SSE session closed."));
  }
}

// ── Unified Transport Session Abstraction ─────────────────────────────────────

interface McpClientSession {
  serverName?: string;
  serverVersion?: string;
  protocolVersion?: string;
  capabilities?: Record<string, unknown>;
  logs: string[];
  rpc: (method: string, params?: Record<string, unknown>) => Promise<Record<string, unknown>>;
  close: () => void;
}

async function openMcpSession(
  target: McpServerTarget,
  fetchImpl: typeof fetch = fetch,
): Promise<McpClientSession> {
  if (target.transport === "stdio") {
    const entry = await acquireStdioEntry(target);
    return {
      serverName: entry.serverInfo?.name ? redactSecrets(entry.serverInfo.name) : undefined,
      serverVersion: entry.serverInfo?.version ? redactSecrets(entry.serverInfo.version) : undefined,
      protocolVersion: entry.protocolVersion,
      capabilities: entry.capabilities,
      logs: [...entry.stderrLines],
      rpc: async (method, params = {}) => {
        const msg = await sendStdioRpc(entry, method, params);
        if (msg.error && !msg.result) {
          const errObj = msg.error as { message?: string; code?: number };
          throw new McpTransportError(redactSecrets(errObj.message || `MCP error (${errObj.code ?? "rpc"})`));
        }
        return (msg.result as Record<string, unknown>) ?? {};
      },
      close: () => {
        // Long-lived process remains pooled in McpStdioPool until idle TTL or eviction.
      },
    };
  }

  const safeUrl = await validateMcpEndpointUrl(target.url ?? "", {
    allowLocalhost: target.allowLocalhost,
  });

  if (target.transport === "sse") {
    const sse = new SseMcpSession(safeUrl, target, fetchImpl);
    await sse.connect();
    try {
      const initMsg = await sse.request("initialize", {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "thryvexa-ide", version: "1.0.0" },
      });
      if (initMsg.error && !initMsg.result) {
        const errMsg = (initMsg.error as { message?: string }).message || "MCP SSE initialize failed.";
        throw new McpTransportError(redactSecrets(errMsg));
      }
      const result = (initMsg.result ?? {}) as {
        protocolVersion?: string;
        serverInfo?: { name?: string; version?: string };
        capabilities?: Record<string, unknown>;
      };
      await sse.notify("notifications/initialized");
      return {
        serverName: result.serverInfo?.name ? redactSecrets(result.serverInfo.name) : undefined,
        serverVersion: result.serverInfo?.version ? redactSecrets(result.serverInfo.version) : undefined,
        protocolVersion: result.protocolVersion,
        capabilities: result.capabilities,
        logs: [],
        rpc: async (method, params = {}) => {
          const msg = await sse.request(method, params);
          if (msg.error && !msg.result) {
            const errObj = msg.error as { message?: string; code?: number };
            throw new McpTransportError(redactSecrets(errObj.message || `MCP error (${errObj.code ?? "rpc"})`));
          }
          return (msg.result as Record<string, unknown>) ?? {};
        },
        close: () => sse.close(),
      };
    } catch (err) {
      sse.close();
      throw err;
    }
  }

  // streamable_http
  let nextId = 1;
  let sessionId: string | undefined;
  const initRes = await postStreamableHttpRpc(
    safeUrl,
    {
      jsonrpc: "2.0",
      id: nextId++,
      method: "initialize",
      params: {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "thryvexa-ide", version: "1.0.0" },
      },
    },
    target,
    undefined,
    fetchImpl,
  );
  if (!initRes.ok) {
    throw new McpTransportError(initRes.error || "MCP Streamable HTTP initialize failed.");
  }
  sessionId = initRes.sessionId;
  const serverInfo = (initRes.result?.serverInfo ?? {}) as { name?: string; version?: string };
  await postStreamableHttpRpc(
    safeUrl,
    { jsonrpc: "2.0", method: "notifications/initialized" },
    target,
    sessionId,
    fetchImpl,
  ).catch(() => undefined);

  return {
    serverName: serverInfo.name ? redactSecrets(serverInfo.name) : undefined,
    serverVersion: serverInfo.version ? redactSecrets(serverInfo.version) : undefined,
    protocolVersion: typeof initRes.result?.protocolVersion === "string" ? initRes.result.protocolVersion : undefined,
    capabilities:
      initRes.result?.capabilities && typeof initRes.result.capabilities === "object"
        ? (initRes.result.capabilities as Record<string, unknown>)
        : undefined,
    logs: [],
    rpc: async (method, params = {}) => {
      const res = await postStreamableHttpRpc(
        safeUrl,
        { jsonrpc: "2.0", id: nextId++, method, params },
        target,
        sessionId,
        fetchImpl,
      );
      if (res.sessionId) sessionId = res.sessionId;
      if (!res.ok) {
        throw new McpTransportError(res.error || `MCP RPC "${method}" failed.`);
      }
      return res.result ?? {};
    },
    close: () => {
      /* stateless per request */
    },
  };
}

// ── Descriptor Parsing & Mutation Classification ──────────────────────────────

function parseToolsResult(raw: Record<string, unknown>): McpToolDescriptor[] {
  const rawTools = Array.isArray(raw.tools) ? raw.tools : [];
  return rawTools
    .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === "object"))
    .slice(0, 100)
    .map((t) => {
      const ann = t.annotations && typeof t.annotations === "object" ? (t.annotations as Record<string, unknown>) : null;
      return {
        name: String(t.name ?? "unnamed"),
        description: redactSecrets(String(t.description ?? "")),
        inputSchema:
          t.inputSchema && typeof t.inputSchema === "object" && !Array.isArray(t.inputSchema)
            ? (t.inputSchema as Record<string, unknown>)
            : undefined,
        annotations: ann
          ? {
              readOnlyHint: typeof ann.readOnlyHint === "boolean" ? ann.readOnlyHint : undefined,
              destructiveHint: typeof ann.destructiveHint === "boolean" ? ann.destructiveHint : undefined,
              idempotentHint: typeof ann.idempotentHint === "boolean" ? ann.idempotentHint : undefined,
              openWorldHint: typeof ann.openWorldHint === "boolean" ? ann.openWorldHint : undefined,
            }
          : undefined,
      };
    });
}

function parseResourcesResult(raw: Record<string, unknown>): McpResourceDescriptor[] {
  const items = Array.isArray(raw.resources) ? raw.resources : [];
  return items
    .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object" && r.uri))
    .slice(0, 100)
    .map((r) => ({
      uri: String(r.uri),
      name: redactSecrets(String(r.name ?? r.uri)),
      description: r.description ? redactSecrets(String(r.description)) : undefined,
      mimeType: r.mimeType ? String(r.mimeType) : undefined,
    }));
}

function parsePromptsResult(raw: Record<string, unknown>): McpPromptDescriptor[] {
  const items = Array.isArray(raw.prompts) ? raw.prompts : [];
  return items
    .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === "object" && p.name))
    .slice(0, 100)
    .map((p) => ({
      name: String(p.name),
      description: p.description ? redactSecrets(String(p.description)) : undefined,
      arguments: Array.isArray(p.arguments)
        ? p.arguments
            .filter((a): a is Record<string, unknown> => Boolean(a && typeof a === "object" && a.name))
            .map((a) => ({
              name: String(a.name),
              description: a.description ? redactSecrets(String(a.description)) : undefined,
              required: typeof a.required === "boolean" ? a.required : undefined,
            }))
        : undefined,
    }));
}

const READ_ONLY_TOOL_PREFIX_RE = /^(get|list|read|search|find|fetch|inspect|view|describe|check|ping|query|count)[_-]?/i;

export function isMutatingMcpTool(toolName: string, annotations?: McpToolDescriptor["annotations"]): boolean {
  if (annotations?.readOnlyHint === true) return false;
  if (annotations?.destructiveHint === true) return true;
  return !READ_ONLY_TOOL_PREFIX_RE.test(toolName.trim());
}

export function isMcpToolAllowed(allowedTools: string[] | undefined, toolName: string): boolean {
  if (!allowedTools || allowedTools.length === 0) return true;
  if (allowedTools.includes("*")) return true;
  return allowedTools.includes(toolName);
}

// ── Public High-Level Protocol Operations ─────────────────────────────────────

export async function inspectMcpServer(
  target: McpServerTarget,
  options?: { fetchImpl?: typeof fetch },
): Promise<McpInspectResult> {
  let session: McpClientSession | null = null;
  try {
    session = await openMcpSession(target, options?.fetchImpl);
    const toolsRaw = await session.rpc("tools/list", {}).catch((err) => {
      throw err;
    });
    const tools = parseToolsResult(toolsRaw).filter((t) => isMcpToolAllowed(target.allowedTools, t.name));

    const resources = await session
      .rpc("resources/list", {})
      .then(parseResourcesResult)
      .catch(() => [] as McpResourceDescriptor[]);

    const prompts = await session
      .rpc("prompts/list", {})
      .then(parsePromptsResult)
      .catch(() => [] as McpPromptDescriptor[]);

    const logs =
      target.transport === "stdio" && target.userId && target.id
        ? getMcpServerLogs(target.userId, target.id)
        : session.logs;

    return {
      ok: true,
      serverName: session.serverName,
      serverVersion: session.serverVersion,
      protocolVersion: session.protocolVersion,
      capabilities: session.capabilities,
      tools,
      resources,
      prompts,
      logs,
    };
  } catch (err) {
    if (err instanceof McpSecurityError) throw err;
    const logs =
      target.transport === "stdio" && target.userId && target.id
        ? getMcpServerLogs(target.userId, target.id)
        : [];
    return {
      ok: false,
      tools: [],
      resources: [],
      prompts: [],
      logs,
      error: redactSecrets(err instanceof Error ? err.message : "MCP inspection failed."),
    };
  } finally {
    session?.close();
  }
}

export async function readMcpResource(
  target: McpServerTarget,
  uri: string,
  options?: { fetchImpl?: typeof fetch },
): Promise<McpResourceReadResult> {
  let session: McpClientSession | null = null;
  try {
    session = await openMcpSession(target, options?.fetchImpl);
    const res = await session.rpc("resources/read", { uri });
    const contentsRaw = Array.isArray(res.contents) ? res.contents : [];
    const contents: McpResourceContent[] = contentsRaw
      .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === "object"))
      .map((c) => ({
        uri: String(c.uri ?? uri),
        mimeType: c.mimeType ? String(c.mimeType) : undefined,
        text: typeof c.text === "string" ? redactSecrets(c.text) : undefined,
        blob: typeof c.blob === "string" ? c.blob : undefined,
      }));
    return {
      ok: true,
      uri,
      contents,
      logs: target.transport === "stdio" && target.userId && target.id ? getMcpServerLogs(target.userId, target.id) : [],
    };
  } catch (err) {
    if (err instanceof McpSecurityError) throw err;
    return {
      ok: false,
      uri,
      contents: [],
      error: redactSecrets(err instanceof Error ? err.message : "Failed to read MCP resource."),
    };
  } finally {
    session?.close();
  }
}

export async function getMcpPrompt(
  target: McpServerTarget,
  name: string,
  args?: Record<string, string>,
  options?: { fetchImpl?: typeof fetch },
): Promise<McpPromptGetResult> {
  let session: McpClientSession | null = null;
  try {
    session = await openMcpSession(target, options?.fetchImpl);
    const res = await session.rpc("prompts/get", {
      name,
      ...(args ? { arguments: args } : {}),
    });
    const messagesRaw = Array.isArray(res.messages) ? res.messages : [];
    const messages: McpPromptMessage[] = messagesRaw
      .filter((m): m is Record<string, unknown> => Boolean(m && typeof m === "object"))
      .map((m) => ({
        role: String(m.role ?? "user"),
        content: redactUnknown(m.content),
      }));
    return {
      ok: true,
      name,
      description: typeof res.description === "string" ? redactSecrets(res.description) : undefined,
      messages,
      logs: target.transport === "stdio" && target.userId && target.id ? getMcpServerLogs(target.userId, target.id) : [],
    };
  } catch (err) {
    if (err instanceof McpSecurityError) throw err;
    return {
      ok: false,
      name,
      messages: [],
      error: redactSecrets(err instanceof Error ? err.message : "Failed to load MCP prompt."),
    };
  } finally {
    session?.close();
  }
}

export async function executeMcpTargetTool(options: {
  target: McpServerTarget;
  toolName: string;
  args?: Record<string, unknown>;
  userId?: string;
  projectId?: string | null;
  runId?: string | null;
  approvalId?: string | null;
  approved?: boolean;
  toolAnnotations?: McpToolDescriptor["annotations"];
  sql?: SqlClient;
  fetchImpl?: typeof fetch;
}): Promise<McpCallResult> {
  const { target, toolName } = options;
  if (!isMcpToolAllowed(target.allowedTools, toolName)) {
    throw new McpSecurityError(`Tool "${toolName}" is not permitted by this MCP server's allowedTools policy.`);
  }

  const policy: McpApprovalPolicy = target.approvalPolicy ?? "mutating";
  const mutating = isMutatingMcpTool(toolName, options.toolAnnotations);
  const needsApproval =
    policy === "always" || (policy === "mutating" && mutating);

  if (needsApproval && !options.approved) {
    const artifactHash = computeApprovalArtifactHash({
      serverId: target.id ?? target.url ?? target.command ?? "direct",
      toolName,
      args: options.args ?? {},
    });

    if (options.userId && options.approvalId) {
      await requireApprovedArtifact(
        {
          approvalId: options.approvalId,
          userId: options.userId,
          artifactHash,
          source: "mcp",
        },
        options.sql,
      );
    } else if (options.userId) {
      const approval = await createApprovalRequest(
        {
          userId: options.userId,
          projectId: options.projectId ?? null,
          source: "mcp",
          runId: options.runId ?? null,
          actionType: "mcp_tool_call",
          authorityLevel: mutating ? 4 : 3,
          target: `mcp://${slugifyMcpServerName(target.name ?? target.id ?? "server")}/${toolName}`,
          payloadPreview: redactSecrets(JSON.stringify(options.args ?? {}, null, 2)),
          artifactHash,
        },
        options.sql,
      );
      throw new McpApprovalRequiredError(
        `MCP tool "${toolName}" requires human approval before execution.`,
        { approvalId: approval.id, artifactHash },
      );
    } else {
      throw new McpApprovalRequiredError(
        `Calling MCP tool "${toolName}" requires explicit human approval.`,
        { artifactHash },
      );
    }
  }

  let session: McpClientSession | null = null;
  try {
    session = await openMcpSession(target, options.fetchImpl);
    const result = await session.rpc("tools/call", {
      name: toolName,
      arguments: options.args ?? {},
    });
    const logs =
      target.transport === "stdio" && target.userId && target.id
        ? getMcpServerLogs(target.userId, target.id)
        : session.logs;
    return {
      ok: true,
      toolName,
      isError: Boolean(result.isError),
      output: redactUnknown(result),
      logs,
    };
  } catch (err) {
    if (err instanceof McpSecurityError || err instanceof McpApprovalRequiredError) throw err;
    const logs =
      target.transport === "stdio" && target.userId && target.id
        ? getMcpServerLogs(target.userId, target.id)
        : [];
    return {
      ok: false,
      toolName,
      output: null,
      logs,
      error: redactSecrets(err instanceof Error ? err.message : "MCP tool execution failed."),
    };
  } finally {
    session?.close();
  }
}

// ── Backward-Compatible Direct URL Helpers ────────────────────────────────────

export async function listMcpTools(options: {
  url?: string;
  token?: string;
  allowLocalhost?: boolean;
  transport?: "stdio" | "sse" | "streamable_http";
  command?: string;
  args?: string[];
  headers?: Record<string, string>;
  env?: Record<string, string>;
  fetchImpl?: typeof fetch;
}): Promise<McpListResult> {
  const target: McpServerTarget = {
    transport: options.transport ?? "streamable_http",
    url: options.url,
    token: options.token,
    allowLocalhost: options.allowLocalhost,
    command: options.command,
    args: options.args,
    headers: options.headers,
    env: options.env,
  };
  const inspected = await inspectMcpServer(target, { fetchImpl: options.fetchImpl });
  return {
    ok: inspected.ok,
    serverName: inspected.serverName,
    serverVersion: inspected.serverVersion,
    tools: inspected.tools,
    logs: inspected.logs,
    error: inspected.error,
  };
}

export async function callMcpTool(options: {
  url?: string;
  token?: string;
  transport?: "stdio" | "sse" | "streamable_http";
  command?: string;
  argsList?: string[];
  headers?: Record<string, string>;
  env?: Record<string, string>;
  toolName: string;
  args?: Record<string, unknown>;
  approved?: boolean;
  approvalId?: string | null;
  userId?: string;
  allowLocalhost?: boolean;
  approvalPolicy?: McpApprovalPolicy;
  sql?: SqlClient;
  fetchImpl?: typeof fetch;
}): Promise<McpCallResult> {
  const target: McpServerTarget = {
    transport: options.transport ?? "streamable_http",
    url: options.url,
    token: options.token,
    allowLocalhost: options.allowLocalhost,
    command: options.command,
    args: options.argsList,
    headers: options.headers,
    env: options.env,
    approvalPolicy: options.approvalPolicy ?? "always",
  };
  return executeMcpTargetTool({
    target,
    toolName: options.toolName,
    args: options.args,
    approved: options.approved,
    approvalId: options.approvalId,
    userId: options.userId,
    sql: options.sql,
    fetchImpl: options.fetchImpl,
  });
}

// ── Agent Tool Discovery (mcp__<serverSlug>__<toolName>) ──────────────────────

export async function discoverAgentMcpTools(
  userId: string,
  options?: { serverIds?: string[]; sql?: SqlClient; fetchImpl?: typeof fetch },
): Promise<McpAgentToolSpec[]> {
  const { listMcpServers, getMcpServerWithSecrets } = await import("./mcp-store.server.ts");
  const servers = await listMcpServers(userId, options?.sql);
  const filterSet = options?.serverIds?.length ? new Set(options.serverIds) : null;
  const active = servers.filter((s) => s.enabled && (!filterSet || filterSet.has(s.id)));

  const out: McpAgentToolSpec[] = [];
  for (const srv of active) {
    const resolved = await getMcpServerWithSecrets(srv.id, userId, options?.sql).catch(() => null);
    if (!resolved) continue;
    const inspected = await inspectMcpServer(resolved.target, { fetchImpl: options?.fetchImpl }).catch(() => null);
    if (!inspected?.ok) continue;

    const serverSlug = slugifyMcpServerName(srv.name);
    for (const tool of inspected.tools) {
      out.push({
        qualifiedName: `mcp__${serverSlug}__${tool.name}`,
        serverId: srv.id,
        serverName: srv.name,
        serverSlug,
        toolName: tool.name,
        description: tool.description || `MCP tool ${tool.name} on ${srv.name}`,
        inputSchema: tool.inputSchema,
        approvalPolicy: srv.approvalPolicy,
        isMutating: isMutatingMcpTool(tool.name, tool.annotations),
      });
    }
  }
  return out;
}
