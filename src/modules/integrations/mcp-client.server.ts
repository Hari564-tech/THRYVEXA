import dns from "node:dns/promises";
import net from "node:net";
import { isPrivateOrMetadataIp } from "../browser-tools/qa.server.ts";
import { redactSecrets, redactUnknown } from "../security/redact.ts";

export class McpSecurityError extends Error {
  readonly status = 403;
  constructor(message: string) {
    super(message);
    this.name = "McpSecurityError";
  }
}

export class McpApprovalRequiredError extends Error {
  readonly status = 409;
  constructor(message: string) {
    super(message);
    this.name = "McpApprovalRequiredError";
  }
}

export interface McpToolDescriptor {
  name: string;
  description: string;
  inputSchema?: Record<string, unknown>;
}

export interface McpListResult {
  ok: boolean;
  serverName?: string;
  serverVersion?: string;
  tools: McpToolDescriptor[];
  error?: string;
}

export interface McpCallResult {
  ok: boolean;
  toolName: string;
  output: unknown;
  isError?: boolean;
  error?: string;
}

export async function validateMcpHttpsUrl(
  rawUrl: string,
  options?: { allowLocalhost?: boolean },
): Promise<string> {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 360) {
    throw new McpSecurityError("MCP endpoint URL must be between 1 and 360 characters.");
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
  const host = parsed.hostname.replace(/^\[(.*)\]$/, "$1").toLowerCase();
  const isLoopback = host === "localhost" || host === "127.0.0.1" || host === "::1";

  if (options?.allowLocalhost && isLoopback && (proto === "http:" || proto === "https:")) {
    return parsed.toString();
  }

  if (proto !== "https:") {
    throw new McpSecurityError("MCP server connections require public https:// URLs (or enable local loopback mode for localhost/127.0.0.1).");
  }

  if (
    !host ||
    host === "localhost" ||
    host === "metadata.google.internal" ||
    host === "metadata" ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".localhost")
  ) {
    throw new McpSecurityError(`Blocked restricted MCP host "${parsed.hostname}".`);
  }

  if (net.isIP(host)) {
    if (isPrivateOrMetadataIp(host)) {
      throw new McpSecurityError(`Blocked private or link-local MCP IP "${host}".`);
    }
    return parsed.toString();
  }

  try {
    const records = await dns.lookup(host, { all: true });
    if (records.length === 0) {
      throw new McpSecurityError(`MCP host "${host}" did not resolve to any public IP address.`);
    }
    if (records.some((r) => isPrivateOrMetadataIp(r.address))) {
      throw new McpSecurityError(`MCP host "${host}" resolved to a private or metadata IP address.`);
    }
  } catch (err) {
    if (err instanceof McpSecurityError) throw err;
    throw new McpSecurityError(`Could not verify public DNS resolution for MCP host "${host}".`);
  }

  return parsed.toString();
}

function buildRpcHeaders(token?: string, sessionId?: string): Record<string, string> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  };
  if (token?.trim()) headers.authorization = `Bearer ${token.trim()}`;
  if (sessionId?.trim()) headers["mcp-session-id"] = sessionId.trim();
  return headers;
}

async function postMcpRpc(
  url: string,
  payload: Record<string, unknown>,
  token?: string,
  sessionId?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{
  ok: boolean;
  status: number;
  sessionId?: string;
  result?: Record<string, unknown>;
  error?: string;
}> {
  const res = await fetchImpl(url, {
    method: "POST",
    redirect: "manual",
    signal: AbortSignal.timeout(12_000),
    headers: buildRpcHeaders(token, sessionId),
    body: JSON.stringify(payload),
  });

  if (res.status >= 300 && res.status < 400) {
    return { ok: false, status: res.status, error: "MCP endpoint attempted a redirect (blocked for SSRF safety)." };
  }
  if (res.status === 401 || res.status === 403) {
    return { ok: false, status: res.status, error: `MCP authentication rejected (${res.status}).` };
  }

  const nextSession = res.headers.get("mcp-session-id") ?? sessionId;
  const rawText = await res.text().catch(() => "");
  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      sessionId: nextSession,
      error: redactSecrets(rawText.slice(0, 200)) || `MCP HTTP ${res.status}`,
    };
  }

  const jsonLine = rawText.startsWith("data:")
    ? rawText
        .split(/\r?\n/)
        .find((l) => l.startsWith("data:"))
        ?.slice(5)
        .trim() || rawText
    : rawText;

  try {
    const parsed = JSON.parse(jsonLine) as {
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
    return { ok: true, status: res.status, sessionId: nextSession, result: parsed.result ?? {} };
  } catch {
    return { ok: false, status: res.status, sessionId: nextSession, error: "MCP server returned non-JSON payload." };
  }
}

export async function listMcpTools(options: {
  url: string;
  token?: string;
  allowLocalhost?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<McpListResult> {
  const safeUrl = await validateMcpHttpsUrl(options.url, { allowLocalhost: options.allowLocalhost });
  const fetchFn = options.fetchImpl ?? fetch;

  const init = await postMcpRpc(
    safeUrl,
    {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "nexus-ide", version: "1.0.0" },
      },
    },
    options.token,
    undefined,
    fetchFn,
  );
  if (!init.ok) {
    return { ok: false, tools: [], error: init.error };
  }

  const serverInfo = (init.result?.serverInfo ?? {}) as { name?: string; version?: string };
  const listRes = await postMcpRpc(
    safeUrl,
    { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
    options.token,
    init.sessionId,
    fetchFn,
  );
  if (!listRes.ok) {
    return {
      ok: false,
      serverName: serverInfo.name,
      serverVersion: serverInfo.version,
      tools: [],
      error: listRes.error,
    };
  }

  const rawTools = Array.isArray(listRes.result?.tools) ? listRes.result.tools : [];
  const tools: McpToolDescriptor[] = rawTools
    .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === "object"))
    .slice(0, 60)
    .map((t) => ({
      name: String(t.name ?? "unnamed"),
      description: redactSecrets(String(t.description ?? "")),
      inputSchema:
        t.inputSchema && typeof t.inputSchema === "object" && !Array.isArray(t.inputSchema)
          ? (t.inputSchema as Record<string, unknown>)
          : undefined,
    }));

  return {
    ok: true,
    serverName: serverInfo.name ? redactSecrets(serverInfo.name) : undefined,
    serverVersion: serverInfo.version ? redactSecrets(serverInfo.version) : undefined,
    tools,
  };
}

export async function callMcpTool(options: {
  url: string;
  token?: string;
  toolName: string;
  args?: Record<string, unknown>;
  approved?: boolean;
  allowLocalhost?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<McpCallResult> {
  if (!options.approved) {
    throw new McpApprovalRequiredError(
      `Calling remote MCP tool "${options.toolName}" requires explicit human approval.`,
    );
  }
  const safeUrl = await validateMcpHttpsUrl(options.url, { allowLocalhost: options.allowLocalhost });
  const fetchFn = options.fetchImpl ?? fetch;

  const init = await postMcpRpc(
    safeUrl,
    {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "nexus-ide", version: "1.0.0" },
      },
    },
    options.token,
    undefined,
    fetchFn,
  );
  if (!init.ok) {
    return { ok: false, toolName: options.toolName, output: null, error: init.error };
  }

  const callRes = await postMcpRpc(
    safeUrl,
    {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: options.toolName,
        arguments: options.args ?? {},
      },
    },
    options.token,
    init.sessionId,
    fetchFn,
  );

  if (!callRes.ok) {
    return { ok: false, toolName: options.toolName, output: null, error: callRes.error };
  }

  return {
    ok: true,
    toolName: options.toolName,
    isError: Boolean(callRes.result?.isError),
    output: redactUnknown(callRes.result ?? {}),
  };
}
