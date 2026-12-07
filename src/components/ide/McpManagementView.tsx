import { useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Play,
  Plus,
  RefreshCw,
  Server,
  ShieldCheck,
  Trash2,
  Wrench,
} from "lucide-react";
import { toast } from "sonner";
import { useIntegrations } from "@/lib/integrations-store";
import { cn } from "@/lib/utils";
import type { McpToolDescriptor } from "@/modules/integrations/mcp-client.server";

export function McpManagementView() {
  const servers = useIntegrations((s) => s.servers);
  const addServer = useIntegrations((s) => s.addServer);
  const removeServer = useIntegrations((s) => s.removeServer);
  const toggleServer = useIntegrations((s) => s.toggleServer);
  const markServer = useIntegrations((s) => s.markServer);

  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [allowLocal, setAllowLocal] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [toolsByServer, setToolsByServer] = useState<Record<string, McpToolDescriptor[]>>({});
  const [toolArgsJson, setToolArgsJson] = useState<Record<string, string>>({});
  const [toolResult, setToolResult] = useState<{
    serverId: string;
    toolName: string;
    ok: boolean;
    output: string;
  } | null>(null);
  const [callingKey, setCallingKey] = useState<string | null>(null);

  const handleAdd = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanUrl = url.trim();
    const cleanName = name.trim();
    if (!cleanName || !cleanUrl) return;
    const isLocalLoopback =
      /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(cleanUrl);
    if (!cleanUrl.startsWith("https://") && !(allowLocal && isLocalLoopback)) {
      toast.error("MCP server endpoints must use public https:// URLs (or enable local loopback checkbox for localhost).");
      return;
    }
    const id = addServer({ name: cleanName, url: cleanUrl, token });
    setName("");
    setUrl("");
    setToken("");
    toast.success(`Added MCP server "${cleanName}"`);
    void testAndListTools(id, cleanUrl, token);
  };

  const testAndListTools = async (serverId: string, endpointUrl: string, authToken: string) => {
    setTestingId(serverId);
    const isLoopback = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(endpointUrl);
    try {
      const res = await fetch("/api/mcp/tools", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "list",
          url: endpointUrl,
          token: authToken || undefined,
          allowLocalhost: allowLocal || isLoopback,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        serverName?: string;
        serverVersion?: string;
        tools?: McpToolDescriptor[];
        error?: string;
      };
      if (!res.ok || !data.ok) {
        markServer(serverId, "error", data.error || `Connection failed (${res.status}).`);
        toast.error(data.error || "MCP server check failed.");
        return;
      }
      const list = Array.isArray(data.tools) ? data.tools : [];
      setToolsByServer((prev) => ({ ...prev, [serverId]: list }));
      const label = data.serverName
        ? `Connected to ${data.serverName}${data.serverVersion ? ` v${data.serverVersion}` : ""} (${list.length} tools)`
        : `Connected (${list.length} tools available)`;
      markServer(serverId, "ok", label);
      toast.success(label);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Network error reaching MCP endpoint.";
      markServer(serverId, "error", msg);
      toast.error(msg);
    } finally {
      setTestingId(null);
    }
  };

  const executeTool = async (
    serverId: string,
    endpointUrl: string,
    authToken: string,
    toolName: string,
  ) => {
    const key = `${serverId}:${toolName}`;
    let parsedArgs: Record<string, unknown> = {};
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

    setCallingKey(key);
    try {
      const res = await fetch("/api/mcp/tools", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "call",
          url: endpointUrl,
          token: authToken || undefined,
          toolName,
          args: parsedArgs,
          approved: true,
          allowLocalhost: /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(endpointUrl),
        }),
      });
      const data = (await res.json()) as { ok?: boolean; output?: unknown; error?: string };
      const textOut = data.ok
        ? typeof data.output === "string"
          ? data.output
          : JSON.stringify(data.output ?? {}, null, 2)
        : data.error || "Tool execution failed.";
      setToolResult({ serverId, toolName, ok: Boolean(data.ok), output: textOut });
      if (data.ok) toast.success(`Executed MCP tool "${toolName}"`);
      else toast.error(data.error || "MCP tool failed");
    } catch (err) {
      setToolResult({
        serverId,
        toolName,
        ok: false,
        output: err instanceof Error ? err.message : "Request failed.",
      });
    } finally {
      setCallingKey(null);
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
              Connect SSRF-guarded HTTPS Model Context Protocol servers, test JSON-RPC initialization, inspect real tool
              schemas, and run tools with explicit human approval.
            </p>
          </div>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-panel px-3 py-1 font-mono text-[11px] text-mist">
            <ShieldCheck className="size-3.5 text-ok" />
            HTTPS + Approval-Gated
          </span>
        </div>

        <form onSubmit={handleAdd} className="grid gap-3 rounded-2xl border border-line bg-panel p-4 sm:grid-cols-12">
          <div className="sm:col-span-3">
            <label className="block text-[11px] text-mist">
              Server Name
              <input
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Context7 / Docs"
                className="mt-1 h-9 w-full rounded-lg border border-line bg-void px-3 text-xs text-ink outline-none focus:border-accent"
              />
            </label>
          </div>
          <div className="sm:col-span-5">
            <label className="block text-[11px] text-mist">
              Public HTTPS Endpoint
              <input
                required
                type="url"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://mcp.example.com/mcp"
                className="mt-1 h-9 w-full rounded-lg border border-line bg-void px-3 font-mono text-xs text-ink outline-none focus:border-accent"
              />
            </label>
          </div>
          <div className="sm:col-span-2">
            <label className="block text-[11px] text-mist">
              Bearer Token (Optional)
              <input
                type="password"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder="Optional"
                className="mt-1 h-9 w-full rounded-lg border border-line bg-void px-3 text-xs text-ink outline-none focus:border-accent"
              />
            </label>
          </div>
          <div className="flex items-end sm:col-span-2">
            <button
              type="submit"
              disabled={!name.trim() || !url.trim()}
              className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-lg bg-accent px-3 text-xs font-semibold text-accent-fg disabled:opacity-40"
            >
              <Plus className="size-3.5" />
              Add Server
            </button>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] text-mist sm:col-span-12">
            <label className="inline-flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={allowLocal}
                onChange={(e) => setAllowLocal(e.target.checked)}
                className="accent-lime-400"
              />
              <span>Allow local loopback MCP servers (http://localhost / http://127.0.0.1)</span>
            </label>
            <span className="text-dim">
              Supports Streamable HTTP/SSE JSON-RPC 2.0 MCP endpoints. Local stdio CLIs need an HTTP bridge (e.g. supergateway).
            </span>
          </div>
        </form>

        {servers.length === 0 ? (
          <div className="rounded-2xl border border-line bg-panel p-8 text-center">
            <Server className="mx-auto size-8 text-dim" />
            <h2 className="mt-3 text-sm font-medium text-ink">No MCP servers configured</h2>
            <p className="mx-auto mt-1 max-w-md text-xs text-mist">
              Only real user-configured HTTPS MCP servers appear here. Add an MCP endpoint above to test connectivity and
              discover tools.
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {servers.map((srv) => {
              const tools = toolsByServer[srv.id] ?? [];
              const isBusy = testingId === srv.id;
              return (
                <section key={srv.id} className="rounded-2xl border border-line bg-panel p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-semibold text-ink">{srv.name}</span>
                        <span
                          className={cn(
                            "rounded-full px-2 py-0.5 font-mono text-[10px] uppercase",
                            !srv.enabled
                              ? "bg-void text-dim"
                              : srv.status === "ok"
                                ? "bg-ok/15 text-ok"
                                : srv.status === "error"
                                  ? "bg-danger/15 text-danger"
                                  : "bg-raised text-mist",
                          )}
                        >
                          {!srv.enabled
                            ? "Disabled"
                            : srv.status === "ok"
                              ? "Connected"
                              : srv.status === "error"
                                ? "Error"
                                : "Not tested"}
                        </span>
                      </div>
                      <p className="mt-1 truncate font-mono text-xs text-mist">{srv.url}</p>
                      {srv.detail ? (
                        <p className={cn("mt-1 flex items-center gap-1.5 text-xs", srv.status === "error" ? "text-danger" : "text-ok")}>
                          {srv.status === "error" ? (
                            <AlertCircle className="size-3.5 shrink-0" />
                          ) : (
                            <CheckCircle2 className="size-3.5 shrink-0" />
                          )}
                          <span>{srv.detail}</span>
                        </p>
                      ) : null}
                      {srv.checkedAt ? (
                        <p className="mt-0.5 text-[11px] text-dim">
                          Last checked: {new Date(srv.checkedAt).toLocaleString()}
                        </p>
                      ) : null}
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        disabled={isBusy || !srv.enabled}
                        onClick={() => void testAndListTools(srv.id, srv.url, srv.token)}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-void px-3 text-xs text-ink hover:bg-raised disabled:opacity-40"
                      >
                        <RefreshCw className={cn("size-3.5", isBusy && "animate-spin")} />
                        {isBusy ? "Testing..." : "Test & List Tools"}
                      </button>
                      <button
                        type="button"
                        onClick={() => toggleServer(srv.id)}
                        className="inline-flex h-8 items-center rounded-lg border border-line bg-void px-3 text-xs text-mist hover:text-ink"
                      >
                        {srv.enabled ? "Disable" : "Enable"}
                      </button>
                      <button
                        type="button"
                        aria-label={`Remove ${srv.name}`}
                        onClick={() => removeServer(srv.id)}
                        className="grid size-8 place-items-center rounded-lg border border-line bg-void text-mist hover:text-danger"
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    </div>
                  </div>

                  {tools.length > 0 ? (
                    <div className="mt-4 space-y-2 border-t border-line pt-3">
                      <div className="flex items-center gap-1.5 text-xs font-medium text-ink">
                        <Wrench className="size-3.5 text-accent" />
                        <span>Discovered Tools ({tools.length})</span>
                      </div>
                      <div className="grid gap-2 md:grid-cols-2">
                        {tools.map((tool) => {
                          const key = `${srv.id}:${tool.name}`;
                          const calling = callingKey === key;
                          return (
                            <div key={tool.name} className="rounded-xl border border-line bg-void p-3 text-xs">
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-mono font-semibold text-ink">{tool.name}</span>
                                <button
                                  type="button"
                                  disabled={calling || !srv.enabled}
                                  onClick={() => void executeTool(srv.id, srv.url, srv.token, tool.name)}
                                  className="inline-flex h-7 items-center gap-1 rounded bg-accent px-2.5 text-[11px] font-medium text-accent-fg disabled:opacity-40"
                                >
                                  <Play className="size-2.5" />
                                  {calling ? "Running..." : "Approve & Run"}
                                </button>
                              </div>
                              <p className="mt-1 text-[11px] text-mist">{tool.description || "No tool description"}</p>
                              <input
                                value={toolArgsJson[key] ?? ""}
                                onChange={(e) => setToolArgsJson((prev) => ({ ...prev, [key]: e.target.value }))}
                                placeholder='Optional JSON args e.g. {"query":"react"}'
                                className="mt-2 h-8 w-full rounded border border-line bg-panel px-2 font-mono text-[11px] text-ink outline-none focus:border-accent"
                              />
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ) : null}

                  {toolResult && toolResult.serverId === srv.id ? (
                    <div className="mt-3 rounded-xl border border-line bg-void p-3">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="font-mono font-medium text-ink">Tool Output: {toolResult.toolName}</span>
                        <span className={toolResult.ok ? "text-ok" : "text-danger"}>
                          {toolResult.ok ? "Success" : "Error"}
                        </span>
                      </div>
                      <pre className="custom-scroll mt-2 max-h-48 overflow-auto font-mono text-[11px] text-mist whitespace-pre-wrap">
                        {toolResult.output}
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
