import { useCallback, useEffect, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  FileText,
  MessageSquareCode,
  Play,
  Plus,
  RefreshCw,
  Server,
  ShieldCheck,
  Terminal,
  Trash2,
  Wrench,
} from "lucide-react";
import { toast } from "sonner";
import { ApprovalInlineBanner } from "@/components/ide/ApprovalInlineBanner";
import { cn } from "@/lib/utils";
import type {
  McpInspectResult,
  McpPromptDescriptor,
  McpResourceDescriptor,
  McpToolDescriptor,
} from "@/modules/integrations/mcp-types";
import type { ApprovalRecord, McpApprovalPolicy, McpServerConfig, McpTransport } from "@/modules/shared/contracts";

type InspectorTab = "tools" | "resources" | "prompts" | "logs";

interface ServerInspectionState {
  tools: McpToolDescriptor[];
  resources: McpResourceDescriptor[];
  prompts: McpPromptDescriptor[];
  logs: string[];
  serverInfoLabel?: string;
}

interface PendingMcpCall {
  serverId: string;
  toolName: string;
  args: Record<string, unknown>;
  approvalId: string;
}

function parseKeyValueLines(raw: string): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    const colon = trimmed.indexOf(":");
    const sep = eq > 0 ? eq : colon > 0 ? colon : -1;
    if (sep <= 0) continue;
    const key = trimmed.slice(0, sep).trim();
    const value = trimmed.slice(sep + 1).trim();
    if (key) out[key] = value;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function parseArgsList(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (Array.isArray(parsed)) return parsed.map((v) => String(v));
    } catch {
      /* fallback to whitespace split */
    }
  }
  const out: string[] = [];
  let cur = "";
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (cur) {
        out.push(cur);
        cur = "";
      }
    } else {
      cur += ch;
    }
  }
  if (cur) out.push(cur);
  return out;
}

export function McpManagementView() {
  const [servers, setServers] = useState<McpServerConfig[]>([]);
  const [loading, setLoading] = useState(true);

  // Add server form state
  const [name, setName] = useState("");
  const [transport, setTransport] = useState<McpTransport>("streamable_http");
  const [url, setUrl] = useState("");
  const [command, setCommand] = useState("");
  const [argsText, setArgsText] = useState("");
  const [token, setToken] = useState("");
  const [envText, setEnvText] = useState("");
  const [allowLocal, setAllowLocal] = useState(false);
  const [approvalPolicy, setApprovalPolicy] = useState<McpApprovalPolicy>("mutating");
  const [submitting, setSubmitting] = useState(false);

  // Per-server runtime inspection state
  const [testingId, setTestingId] = useState<string | null>(null);
  const [inspectedByServer, setInspectedByServer] = useState<Record<string, ServerInspectionState>>({});
  const [activeTabByServer, setActiveTabByServer] = useState<Record<string, InspectorTab>>({});
  const [toolArgsJson, setToolArgsJson] = useState<Record<string, string>>({});
  const [callingKey, setCallingKey] = useState<string | null>(null);
  const [pendingCall, setPendingCall] = useState<PendingMcpCall | null>(null);
  const [outputPanel, setOutputPanel] = useState<{
    serverId: string;
    label: string;
    ok: boolean;
    output: string;
  } | null>(null);

  const loadServers = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/mcp/servers");
      if (!res.ok) return;
      const data = (await res.json()) as { ok?: boolean; servers?: McpServerConfig[] };
      if (data.ok && Array.isArray(data.servers)) {
        setServers(data.servers);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadServers();
  }, [loadServers]);

  const inspectServer = async (serverId: string) => {
    setTestingId(serverId);
    try {
      const res = await fetch("/api/mcp/servers", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "inspect", serverId }),
      });
      const data = (await res.json()) as McpInspectResult & { server?: McpServerConfig };
      if (data.server) {
        setServers((prev) => prev.map((s) => (s.id === serverId ? data.server! : s)));
      } else {
        await loadServers();
      }
      setInspectedByServer((prev) => ({
        ...prev,
        [serverId]: {
          tools: Array.isArray(data.tools) ? data.tools : [],
          resources: Array.isArray(data.resources) ? data.resources : [],
          prompts: Array.isArray(data.prompts) ? data.prompts : [],
          logs: Array.isArray(data.logs) ? data.logs : [],
          serverInfoLabel: data.serverName
            ? `${data.serverName}${data.serverVersion ? ` v${data.serverVersion}` : ""}`
            : undefined,
        },
      }));
      if (!res.ok || !data.ok) {
        toast.error(data.error || "MCP server inspection failed.");
        return;
      }
      toast.success(
        `Connected${data.serverName ? ` to ${data.serverName}` : ""} (${data.tools?.length ?? 0} tools, ${data.resources?.length ?? 0} resources, ${data.prompts?.length ?? 0} prompts)`,
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Network error reaching MCP server.");
    } finally {
      setTestingId(null);
    }
  };

  const refreshLogs = async (serverId: string) => {
    const res = await fetch(`/api/mcp/servers?id=${encodeURIComponent(serverId)}&action=logs`);
    const data = (await res.json()) as { ok?: boolean; logs?: string[] };
    if (res.ok && data.ok) {
      setInspectedByServer((prev) => ({
        ...prev,
        [serverId]: {
          tools: prev[serverId]?.tools ?? [],
          resources: prev[serverId]?.resources ?? [],
          prompts: prev[serverId]?.prompts ?? [],
          logs: Array.isArray(data.logs) ? data.logs : [],
          serverInfoLabel: prev[serverId]?.serverInfoLabel,
        },
      }));
    }
  };

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = name.trim();
    if (!cleanName) return;

    setSubmitting(true);
    try {
      const payload: Record<string, unknown> = {
        action: "create",
        name: cleanName,
        transport,
        approvalPolicy,
        allowLocalhost: allowLocal,
      };
      if (transport === "stdio") {
        payload.command = command.trim();
        payload.args = parseArgsList(argsText);
        payload.env = parseKeyValueLines(envText);
      } else {
        payload.url = url.trim();
        const headers = parseKeyValueLines(envText) ?? {};
        if (token.trim()) {
          headers.authorization = `Bearer ${token.trim()}`;
        }
        if (Object.keys(headers).length > 0) {
          payload.headers = headers;
        }
      }

      const res = await fetch("/api/mcp/servers", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as { ok?: boolean; server?: McpServerConfig; error?: string };
      if (!res.ok || !data.ok || !data.server) {
        toast.error(data.error || "Failed to add MCP server.");
        return;
      }

      setServers((prev) => [data.server!, ...prev]);
      setName("");
      setUrl("");
      setCommand("");
      setArgsText("");
      setToken("");
      setEnvText("");
      toast.success(`Added MCP server "${data.server.name}"`);
      void inspectServer(data.server.id);
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleEnabled = async (srv: McpServerConfig) => {
    const res = await fetch("/api/mcp/servers", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: srv.id, enabled: !srv.enabled }),
    });
    const data = (await res.json()) as { ok?: boolean; server?: McpServerConfig; error?: string };
    if (!res.ok || !data.ok || !data.server) {
      toast.error(data.error || "Failed to update server.");
      return;
    }
    setServers((prev) => prev.map((item) => (item.id === srv.id ? data.server! : item)));
    toast.success(`${srv.name} ${data.server.enabled ? "enabled" : "disabled"}`);
  };

  const handleChangePolicy = async (srv: McpServerConfig, nextPolicy: McpApprovalPolicy) => {
    const res = await fetch("/api/mcp/servers", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: srv.id, approvalPolicy: nextPolicy }),
    });
    const data = (await res.json()) as { ok?: boolean; server?: McpServerConfig; error?: string };
    if (!res.ok || !data.ok || !data.server) {
      toast.error(data.error || "Failed to update approval policy.");
      return;
    }
    setServers((prev) => prev.map((item) => (item.id === srv.id ? data.server! : item)));
    toast.success(`Approval policy for ${srv.name} set to "${nextPolicy}"`);
  };

  const handleDelete = async (srv: McpServerConfig) => {
    const res = await fetch(`/api/mcp/servers?id=${encodeURIComponent(srv.id)}`, {
      method: "DELETE",
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      toast.error(data.error || "Failed to remove MCP server.");
      return;
    }
    setServers((prev) => prev.filter((item) => item.id !== srv.id));
    toast.success(`Removed MCP server "${srv.name}"`);
  };

  const runTool = async (
    serverId: string,
    toolName: string,
    overrideArgs?: Record<string, unknown>,
    approvalId?: string,
  ) => {
    const key = `${serverId}:${toolName}`;
    let parsedArgs = overrideArgs ?? {};
    if (!overrideArgs) {
      const rawJson = toolArgsJson[key]?.trim();
      if (rawJson) {
        try {
          const parsed = JSON.parse(rawJson) as unknown;
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            toast.error("Tool arguments must be a JSON object.");
            return;
          }
          parsedArgs = parsed as Record<string, unknown>;
        } catch {
          toast.error("Invalid JSON arguments.");
          return;
        }
      }
    }

    setCallingKey(key);
    try {
      const res = await fetch("/api/mcp/servers", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "call",
          serverId,
          toolName,
          args: parsedArgs,
          ...(approvalId ? { approvalId } : {}),
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        requiresApproval?: boolean;
        approvalId?: string;
        output?: unknown;
        logs?: string[];
        error?: string;
      };

      if (res.status === 409 && data.requiresApproval && data.approvalId) {
        setPendingCall({ serverId, toolName, args: parsedArgs, approvalId: data.approvalId });
        window.dispatchEvent(new CustomEvent("thryvexa:approval-required"));
        toast.info(`Approval required before running "${toolName}". Approve in the banner above.`);
        return;
      }

      if (Array.isArray(data.logs) && data.logs.length > 0) {
        setInspectedByServer((prev) => ({
          ...prev,
          [serverId]: {
            tools: prev[serverId]?.tools ?? [],
            resources: prev[serverId]?.resources ?? [],
            prompts: prev[serverId]?.prompts ?? [],
            logs: data.logs!,
            serverInfoLabel: prev[serverId]?.serverInfoLabel,
          },
        }));
      }

      const textOut = data.ok
        ? typeof data.output === "string"
          ? data.output
          : JSON.stringify(data.output ?? {}, null, 2)
        : data.error || "Tool execution failed.";
      setOutputPanel({ serverId, label: `Tool: ${toolName}`, ok: Boolean(data.ok), output: textOut });
      if (data.ok) toast.success(`Executed MCP tool "${toolName}"`);
      else toast.error(data.error || "MCP tool failed");
    } catch (err) {
      setOutputPanel({
        serverId,
        label: `Tool: ${toolName}`,
        ok: false,
        output: err instanceof Error ? err.message : "Request failed.",
      });
    } finally {
      setCallingKey(null);
    }
  };

  const handleReadResource = async (serverId: string, uri: string) => {
    setCallingKey(`${serverId}:res:${uri}`);
    try {
      const res = await fetch("/api/mcp/servers", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "read_resource", serverId, uri }),
      });
      const data = (await res.json()) as { ok?: boolean; contents?: unknown; error?: string };
      setOutputPanel({
        serverId,
        label: `Resource: ${uri}`,
        ok: Boolean(data.ok),
        output: data.ok ? JSON.stringify(data.contents ?? [], null, 2) : data.error || "Failed to read resource.",
      });
    } finally {
      setCallingKey(null);
    }
  };

  const handleGetPrompt = async (serverId: string, promptName: string) => {
    setCallingKey(`${serverId}:prompt:${promptName}`);
    try {
      const res = await fetch("/api/mcp/servers", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "get_prompt", serverId, name: promptName }),
      });
      const data = (await res.json()) as { ok?: boolean; messages?: unknown; error?: string };
      setOutputPanel({
        serverId,
        label: `Prompt: ${promptName}`,
        ok: Boolean(data.ok),
        output: data.ok ? JSON.stringify(data.messages ?? [], null, 2) : data.error || "Failed to load prompt.",
      });
    } finally {
      setCallingKey(null);
    }
  };

  const handleApprovalDecided = (approval: ApprovalRecord) => {
    if (!pendingCall || pendingCall.approvalId !== approval.id) return;
    const call = pendingCall;
    setPendingCall(null);
    if (approval.status === "approved") {
      void runTool(call.serverId, call.toolName, call.args, approval.id);
    } else {
      toast.info(`Denied MCP tool "${call.toolName}".`);
    }
  };

  return (
    <div className="custom-scroll min-h-0 flex-1 overflow-y-auto bg-void px-5 py-6">
      <div className="mx-auto max-w-5xl space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-line pb-4">
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-ink" style={{ fontFamily: "var(--font-display)" }}>
              MCP Servers &amp; Tool Registry
            </h1>
            <p className="mt-1 text-xs text-mist">
              Persist and manage real <span className="font-mono text-ink">stdio</span>,{" "}
              <span className="font-mono text-ink">SSE</span>, and{" "}
              <span className="font-mono text-ink">Streamable HTTP</span> MCP servers with AES-256-GCM encrypted headers/env,
              SSRF guards, live resources/prompts inspection, stderr logs, and HITL approval gates.
            </p>
          </div>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-panel px-3 py-1 font-mono text-[11px] text-mist">
            <ShieldCheck className="size-3.5 text-ok" />
            Vault + HITL-Gated
          </span>
        </div>

        <ApprovalInlineBanner source="mcp" onDecided={handleApprovalDecided} />

        <form onSubmit={(e) => void handleAdd(e)} className="grid gap-3 rounded-2xl border border-line bg-panel p-4 sm:grid-cols-12">
          <div className="sm:col-span-3">
            <label className="block text-[11px] text-mist">
              Server Name
              <input
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Filesystem / Context7"
                className="mt-1 h-9 w-full rounded-lg border border-line bg-void px-3 text-xs text-ink outline-none focus:border-accent"
              />
            </label>
          </div>

          <div className="sm:col-span-3">
            <label className="block text-[11px] text-mist">
              Transport
              <select
                value={transport}
                onChange={(e) => setTransport(e.target.value as McpTransport)}
                className="mt-1 h-9 w-full rounded-lg border border-line bg-void px-3 font-mono text-xs text-ink outline-none focus:border-accent"
              >
                <option value="streamable_http">Streamable HTTP</option>
                <option value="sse">SSE (HTTP Event Stream)</option>
                <option value="stdio">Local stdio Process</option>
              </select>
            </label>
          </div>

          <div className="sm:col-span-3">
            <label className="block text-[11px] text-mist">
              Approval Policy
              <select
                value={approvalPolicy}
                onChange={(e) => setApprovalPolicy(e.target.value as McpApprovalPolicy)}
                className="mt-1 h-9 w-full rounded-lg border border-line bg-void px-3 font-mono text-xs text-ink outline-none focus:border-accent"
              >
                <option value="mutating">Mutating Tools (Recommended)</option>
                <option value="always">Always Require Approval</option>
                <option value="never">Auto-Approve (Trusted)</option>
              </select>
            </label>
          </div>

          <div className="flex items-end sm:col-span-3">
            <button
              type="submit"
              disabled={submitting || !name.trim() || (transport === "stdio" ? !command.trim() : !url.trim())}
              className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-lg bg-accent px-3 text-xs font-semibold text-accent-fg disabled:opacity-40"
            >
              <Plus className="size-3.5" />
              {submitting ? "Saving..." : "Add MCP Server"}
            </button>
          </div>

          {transport === "stdio" ? (
            <>
              <div className="sm:col-span-4">
                <label className="block text-[11px] text-mist">
                  Command Executable
                  <input
                    required
                    value={command}
                    onChange={(e) => setCommand(e.target.value)}
                    placeholder="npx or node"
                    className="mt-1 h-9 w-full rounded-lg border border-line bg-void px-3 font-mono text-xs text-ink outline-none focus:border-accent"
                  />
                </label>
              </div>
              <div className="sm:col-span-4">
                <label className="block text-[11px] text-mist">
                  Arguments
                  <input
                    value={argsText}
                    onChange={(e) => setArgsText(e.target.value)}
                    placeholder="-y @modelcontextprotocol/server-filesystem ."
                    className="mt-1 h-9 w-full rounded-lg border border-line bg-void px-3 font-mono text-xs text-ink outline-none focus:border-accent"
                  />
                </label>
              </div>
              <div className="sm:col-span-4">
                <label className="block text-[11px] text-mist">
                  Encrypted Env Vars (KEY=VALUE per line)
                  <textarea
                    rows={1}
                    value={envText}
                    onChange={(e) => setEnvText(e.target.value)}
                    placeholder="API_KEY=secret"
                    className="mt-1 h-9 w-full resize-none rounded-lg border border-line bg-void px-3 py-2 font-mono text-xs text-ink outline-none focus:border-accent"
                  />
                </label>
              </div>
            </>
          ) : (
            <>
              <div className="sm:col-span-6">
                <label className="block text-[11px] text-mist">
                  Endpoint URL
                  <input
                    required
                    type="url"
                    value={url}
                    onChange={(e) => setUrl(e.target.value)}
                    placeholder={transport === "sse" ? "https://mcp.example.com/sse" : "https://mcp.example.com/mcp"}
                    className="mt-1 h-9 w-full rounded-lg border border-line bg-void px-3 font-mono text-xs text-ink outline-none focus:border-accent"
                  />
                </label>
              </div>
              <div className="sm:col-span-3">
                <label className="block text-[11px] text-mist">
                  Bearer Token (Encrypted)
                  <input
                    type="password"
                    value={token}
                    onChange={(e) => setToken(e.target.value)}
                    placeholder="Optional"
                    className="mt-1 h-9 w-full rounded-lg border border-line bg-void px-3 text-xs text-ink outline-none focus:border-accent"
                  />
                </label>
              </div>
              <div className="sm:col-span-3">
                <label className="block text-[11px] text-mist">
                  Extra Headers (KEY=VALUE)
                  <input
                    value={envText}
                    onChange={(e) => setEnvText(e.target.value)}
                    placeholder="X-Api-Key=..."
                    className="mt-1 h-9 w-full rounded-lg border border-line bg-void px-3 font-mono text-xs text-ink outline-none focus:border-accent"
                  />
                </label>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] text-mist sm:col-span-12">
                <label className="inline-flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={allowLocal}
                    onChange={(e) => setAllowLocal(e.target.checked)}
                    className="accent-lime-400"
                  />
                  <span>Allow localhost / private loopback endpoints (169.254.0.0/16 &amp; fe80::/10 remain blocked)</span>
                </label>
              </div>
            </>
          )}
        </form>

        {loading && servers.length === 0 ? (
          <div className="rounded-2xl border border-line bg-panel p-8 text-center text-xs text-mist">
            Loading encrypted MCP servers...
          </div>
        ) : servers.length === 0 ? (
          <div className="rounded-2xl border border-line bg-panel p-8 text-center">
            <Server className="mx-auto size-8 text-dim" />
            <h2 className="mt-3 text-sm font-medium text-ink">No MCP servers configured</h2>
            <p className="mx-auto mt-1 max-w-md text-xs text-mist">
              Add a stdio command or an SSE / Streamable HTTP endpoint above. Secrets are encrypted at rest in the THRYVEXA vault.
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {servers.map((srv) => {
              const inspection = inspectedByServer[srv.id];
              const tab = activeTabByServer[srv.id] ?? "tools";
              const isBusy = testingId === srv.id;

              return (
                <section key={srv.id} className="rounded-2xl border border-line bg-panel p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-ink">{srv.name}</span>
                        <span className="rounded-full border border-line bg-void px-2 py-0.5 font-mono text-[10px] text-mist uppercase">
                          {srv.transport}
                        </span>
                        <span
                          className={cn(
                            "rounded-full px-2 py-0.5 font-mono text-[10px] uppercase",
                            !srv.enabled
                              ? "bg-void text-dim"
                              : srv.lastStatus === "connected"
                                ? "bg-ok/15 text-ok"
                                : srv.lastStatus === "error"
                                  ? "bg-danger/15 text-danger"
                                  : "bg-raised text-mist",
                          )}
                        >
                          {!srv.enabled
                            ? "Disabled"
                            : srv.lastStatus === "connected"
                              ? "Connected"
                              : srv.lastStatus === "error"
                                ? "Error"
                                : "Disconnected"}
                        </span>
                        {srv.hasHeaders || srv.hasEnv ? (
                          <span className="rounded-full bg-void px-2 py-0.5 font-mono text-[10px] text-dim">
                            Vault Encrypted
                          </span>
                        ) : null}
                      </div>

                      <p className="mt-1 truncate font-mono text-xs text-mist">
                        {srv.transport === "stdio"
                          ? `${srv.command ?? ""} ${(srv.args ?? []).join(" ")}`.trim()
                          : srv.url}
                      </p>

                      {srv.lastError ? (
                        <p className="mt-1 flex items-center gap-1.5 text-xs text-danger">
                          <AlertCircle className="size-3.5 shrink-0" />
                          <span>{srv.lastError}</span>
                        </p>
                      ) : inspection?.serverInfoLabel ? (
                        <p className="mt-1 flex items-center gap-1.5 text-xs text-ok">
                          <CheckCircle2 className="size-3.5 shrink-0" />
                          <span>{inspection.serverInfoLabel}</span>
                        </p>
                      ) : null}
                    </div>

                    <div className="flex flex-wrap shrink-0 items-center gap-1.5">
                      <select
                        aria-label={`Approval policy for ${srv.name}`}
                        value={srv.approvalPolicy}
                        onChange={(e) => void handleChangePolicy(srv, e.target.value as McpApprovalPolicy)}
                        className="h-8 rounded-lg border border-line bg-void px-2 font-mono text-[11px] text-ink outline-none"
                      >
                        <option value="mutating">Policy: mutating</option>
                        <option value="always">Policy: always</option>
                        <option value="never">Policy: never</option>
                      </select>
                      <button
                        type="button"
                        disabled={isBusy || !srv.enabled}
                        onClick={() => void inspectServer(srv.id)}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-void px-3 text-xs text-ink hover:bg-raised disabled:opacity-40"
                      >
                        <RefreshCw className={cn("size-3.5", isBusy && "animate-spin")} />
                        {isBusy ? "Inspecting..." : "Connect & Inspect"}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleToggleEnabled(srv)}
                        className="inline-flex h-8 items-center rounded-lg border border-line bg-void px-3 text-xs text-mist hover:text-ink"
                      >
                        {srv.enabled ? "Disable" : "Enable"}
                      </button>
                      <button
                        type="button"
                        aria-label={`Remove ${srv.name}`}
                        onClick={() => void handleDelete(srv)}
                        className="grid size-8 place-items-center rounded-lg border border-line bg-void text-mist hover:text-danger"
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    </div>
                  </div>

                  {inspection ? (
                    <div className="mt-4 space-y-3 border-t border-line pt-3">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {(
                          [
                            { id: "tools", label: `Tools (${inspection.tools.length})`, icon: Wrench },
                            { id: "resources", label: `Resources (${inspection.resources.length})`, icon: FileText },
                            { id: "prompts", label: `Prompts (${inspection.prompts.length})`, icon: MessageSquareCode },
                            { id: "logs", label: `Stderr Logs (${inspection.logs.length})`, icon: Terminal },
                          ] as const
                        ).map((t) => {
                          const Icon = t.icon;
                          return (
                            <button
                              key={t.id}
                              type="button"
                              onClick={() => {
                                setActiveTabByServer((prev) => ({ ...prev, [srv.id]: t.id }));
                                if (t.id === "logs") void refreshLogs(srv.id);
                              }}
                              className={cn(
                                "inline-flex h-7 items-center gap-1.5 rounded-lg border px-2.5 text-[11px]",
                                tab === t.id
                                  ? "border-accent bg-raised font-medium text-ink"
                                  : "border-line bg-void text-mist hover:text-ink",
                              )}
                            >
                              <Icon className="size-3" />
                              {t.label}
                            </button>
                          );
                        })}
                      </div>

                      {tab === "tools" ? (
                        inspection.tools.length === 0 ? (
                          <p className="text-xs text-dim">No tools reported by this server.</p>
                        ) : (
                          <div className="grid gap-2 md:grid-cols-2">
                            {inspection.tools.map((tool) => {
                              const key = `${srv.id}:${tool.name}`;
                              const calling = callingKey === key;
                              return (
                                <div key={tool.name} className="rounded-xl border border-line bg-void p-3 text-xs">
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="font-mono font-semibold text-ink">{tool.name}</span>
                                    <button
                                      type="button"
                                      disabled={calling || !srv.enabled}
                                      onClick={() => void runTool(srv.id, tool.name)}
                                      className="inline-flex h-7 items-center gap-1 rounded bg-accent px-2.5 text-[11px] font-medium text-accent-fg disabled:opacity-40"
                                    >
                                      <Play className="size-2.5" />
                                      {calling ? "Running..." : "Run Tool"}
                                    </button>
                                  </div>
                                  <p className="mt-1 text-[11px] text-mist">{tool.description || "No tool description"}</p>
                                  <input
                                    value={toolArgsJson[key] ?? ""}
                                    onChange={(e) => setToolArgsJson((prev) => ({ ...prev, [key]: e.target.value }))}
                                    placeholder='Optional JSON args e.g. {"path":"README.md"}'
                                    className="mt-2 h-8 w-full rounded border border-line bg-panel px-2 font-mono text-[11px] text-ink outline-none focus:border-accent"
                                  />
                                </div>
                              );
                            })}
                          </div>
                        )
                      ) : null}

                      {tab === "resources" ? (
                        inspection.resources.length === 0 ? (
                          <p className="text-xs text-dim">No resources exposed by this server.</p>
                        ) : (
                          <div className="space-y-2">
                            {inspection.resources.map((resItem) => (
                              <div
                                key={resItem.uri}
                                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-void p-3 text-xs"
                              >
                                <div className="min-w-0">
                                  <p className="font-mono font-medium text-ink">{resItem.name}</p>
                                  <p className="truncate font-mono text-[11px] text-mist">{resItem.uri}</p>
                                </div>
                                <button
                                  type="button"
                                  disabled={callingKey === `${srv.id}:res:${resItem.uri}`}
                                  onClick={() => void handleReadResource(srv.id, resItem.uri)}
                                  className="inline-flex h-7 items-center gap-1 rounded border border-line bg-panel px-2.5 text-[11px] text-ink hover:bg-raised"
                                >
                                  Read Resource
                                </button>
                              </div>
                            ))}
                          </div>
                        )
                      ) : null}

                      {tab === "prompts" ? (
                        inspection.prompts.length === 0 ? (
                          <p className="text-xs text-dim">No prompts exposed by this server.</p>
                        ) : (
                          <div className="space-y-2">
                            {inspection.prompts.map((prompt) => (
                              <div
                                key={prompt.name}
                                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-void p-3 text-xs"
                              >
                                <div className="min-w-0">
                                  <p className="font-mono font-medium text-ink">{prompt.name}</p>
                                  {prompt.description ? (
                                    <p className="text-[11px] text-mist">{prompt.description}</p>
                                  ) : null}
                                </div>
                                <button
                                  type="button"
                                  disabled={callingKey === `${srv.id}:prompt:${prompt.name}`}
                                  onClick={() => void handleGetPrompt(srv.id, prompt.name)}
                                  className="inline-flex h-7 items-center gap-1 rounded border border-line bg-panel px-2.5 text-[11px] text-ink hover:bg-raised"
                                >
                                  Preview Prompt
                                </button>
                              </div>
                            ))}
                          </div>
                        )
                      ) : null}

                      {tab === "logs" ? (
                        <div className="space-y-2">
                          <div className="flex items-center justify-between">
                            <span className="text-[11px] text-mist">
                              Last 200 redacted stderr lines ({srv.transport === "stdio" ? "stdio process" : "transport"})
                            </span>
                            <button
                              type="button"
                              onClick={() => void refreshLogs(srv.id)}
                              className="inline-flex h-7 items-center gap-1 rounded border border-line bg-void px-2 text-[11px] text-mist hover:text-ink"
                            >
                              <RefreshCw className="size-3" />
                              Refresh Logs
                            </button>
                          </div>
                          <pre className="custom-scroll max-h-56 overflow-auto rounded-xl border border-line bg-void p-3 font-mono text-[11px] whitespace-pre-wrap text-mist">
                            {inspection.logs.length > 0 ? inspection.logs.join("\n") : "No stderr output captured."}
                          </pre>
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  {outputPanel && outputPanel.serverId === srv.id ? (
                    <div className="mt-3 rounded-xl border border-line bg-void p-3">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="font-mono font-medium text-ink">{outputPanel.label}</span>
                        <span className={outputPanel.ok ? "text-ok" : "text-danger"}>
                          {outputPanel.ok ? "Success" : "Error"}
                        </span>
                      </div>
                      <pre className="custom-scroll mt-2 max-h-48 overflow-auto font-mono text-[11px] whitespace-pre-wrap text-mist">
                        {outputPanel.output}
                      </pre>
                    </div>
                  ) : null}
                </section>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
