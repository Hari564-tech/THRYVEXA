import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Bot,
  History,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Server,
  ShieldCheck,
  Sliders,
  Sparkles,
  Square,
  Trash2,
  Wrench,
} from "lucide-react";
import { toast } from "sonner";
import type {
  CustomAgentRecord,
  CustomAgentVersionRecord,
} from "@/modules/agents/custom-agents.server";
import { DEFAULT_MODEL_CATALOG } from "@/modules/model-gateway/registry";
import type { RoutingMode } from "@/modules/model-gateway/types";
import {
  DEFAULT_AGENT_CAPABILITY_PERMISSIONS,
  type AgentCapabilityPermissions,
  type McpServerConfig,
  type SkillManifest,
} from "@/modules/shared/contracts";

const CAPABILITY_OPTIONS: Array<{
  key: keyof AgentCapabilityPermissions;
  label: string;
  hint: string;
}> = [
  { key: "read", label: "Workspace Read", hint: "Inspect files & search symbols" },
  { key: "write", label: "Workspace Write", hint: "Propose/apply file edits (HITL gated for deletes)" },
  { key: "terminal", label: "Terminal Runner", hint: "Run build, lint, and test commands" },
  { key: "mcp", label: "MCP Tools", hint: "Invoke bound Model Context Protocol tools" },
  { key: "plugins", label: "Plugin Connectors", hint: "Outbound Slack, Email, GitHub, WhatsApp (HITL)" },
  { key: "deploy", label: "Deployments", hint: "Trigger preview/production deployments (HITL)" },
  { key: "browser", label: "Browser QA", hint: "Inspect DOM, console, and network in preview" },
];

function buildToolPermissionsFromCapabilities(
  caps: AgentCapabilityPermissions,
): Array<{ toolName: string; allowed: boolean; requiresApproval: boolean }> {
  const perms: Array<{ toolName: string; allowed: boolean; requiresApproval: boolean }> = [];
  if (caps.read) perms.push({ toolName: "workspace_read", allowed: true, requiresApproval: false });
  if (caps.write) perms.push({ toolName: "workspace_write", allowed: true, requiresApproval: true });
  if (caps.terminal) perms.push({ toolName: "terminal_build_test", allowed: true, requiresApproval: false });
  if (caps.mcp) perms.push({ toolName: "mcp_scoped_call", allowed: true, requiresApproval: true });
  if (caps.browser) perms.push({ toolName: "browser_inspect", allowed: true, requiresApproval: false });
  if (caps.deploy) perms.push({ toolName: "deploy_prepare_approval", allowed: true, requiresApproval: true });
  return perms;
}

interface AgentsMdSummary {
  files: Array<{ relativePath: string; byteLength: number }>;
  buildCommands: string[];
  conventions: string[];
  prohibitedActions: string[];
}

export function CustomAgentBuilder() {
  const [agents, setAgents] = useState<CustomAgentRecord[]>([]);
  const [skills, setSkills] = useState<SkillManifest[]>([]);
  const [mcpServers, setMcpServers] = useState<McpServerConfig[]>([]);
  const [agentsMd, setAgentsMd] = useState<AgentsMdSummary | null>(null);

  const [loading, setLoading] = useState(false);
  const [reloadingSkills, setReloadingSkills] = useState(false);
  const [openForm, setOpenForm] = useState(false);
  const [editingAgentId, setEditingAgentId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  // Form fields
  const [slug, setSlug] = useState("");
  const [name, setName] = useState("");
  const [role, setRole] = useState("Specialist Engineer");
  const [description, setDescription] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [routingMode, setRoutingMode] = useState<RoutingMode>("smart");
  const [modelId, setModelId] = useState("");
  const [temperature, setTemperature] = useState(0.3);
  const [maxTokens, setMaxTokens] = useState(2400);
  const [systemPrompt, setSystemPrompt] = useState(
    "You inspect TypeScript modules carefully and propose minimal, type-safe patches verified against tests.",
  );
  const [agentsRules, setAgentsRules] = useState("");
  const [skillSlugs, setSkillSlugs] = useState<string[]>([]);
  const [mcpServerIds, setMcpServerIds] = useState<string[]>([]);
  const [manualMcpInput, setManualMcpInput] = useState("");
  const [capabilities, setCapabilities] = useState<AgentCapabilityPermissions>({
    ...DEFAULT_AGENT_CAPABILITY_PERMISSIONS,
  });

  // Version history state
  const [historyAgent, setHistoryAgent] = useState<CustomAgentRecord | null>(null);
  const [versions, setVersions] = useState<CustomAgentVersionRecord[]>([]);
  const [loadingVersions, setLoadingVersions] = useState(false);
  const [rollingBackVersion, setRollingBackVersion] = useState<number | null>(null);

  // Run agent SSE state
  const [runAgent, setRunAgent] = useState<CustomAgentRecord | null>(null);
  const [runPrompt, setRunPrompt] = useState("");
  const [running, setRunning] = useState(false);
  const [runOutput, setRunOutput] = useState("");
  const [runEvents, setRunEvents] = useState<string[]>([]);
  const [runError, setRunError] = useState("");
  const runAbortRef = useRef<AbortController | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [agentsRes, skillsRes, mcpRes] = await Promise.all([
        fetch("/api/agents/custom"),
        fetch("/api/skills").catch(() => null),
        fetch("/api/mcp/servers").catch(() => null),
      ]);

      if (agentsRes.ok) {
        const data = (await agentsRes.json()) as { ok?: boolean; agents?: CustomAgentRecord[] };
        if (data.ok && Array.isArray(data.agents)) {
          setAgents(data.agents);
        }
      }

      if (skillsRes && skillsRes.ok) {
        const sData = (await skillsRes.json()) as {
          ok?: boolean;
          skills?: SkillManifest[];
          agentsMd?: AgentsMdSummary;
        };
        if (sData.ok && Array.isArray(sData.skills)) {
          setSkills(sData.skills);
        }
        if (sData.ok && sData.agentsMd) {
          setAgentsMd(sData.agentsMd);
        }
      }

      if (mcpRes && mcpRes.ok) {
        const mData = (await mcpRes.json()) as { ok?: boolean; servers?: McpServerConfig[] };
        if (mData.ok && Array.isArray(mData.servers)) {
          setMcpServers(mData.servers);
        }
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
    return () => {
      runAbortRef.current?.abort();
    };
  }, [loadAll]);

  const resetForm = useCallback(() => {
    setEditingAgentId(null);
    setSlug("");
    setName("");
    setRole("Specialist Engineer");
    setDescription("");
    setEnabled(true);
    setRoutingMode("smart");
    setModelId("");
    setTemperature(0.3);
    setMaxTokens(2400);
    setSystemPrompt(
      "You inspect TypeScript modules carefully and propose minimal, type-safe patches verified against tests.",
    );
    setAgentsRules("");
    setSkillSlugs([]);
    setMcpServerIds([]);
    setManualMcpInput("");
    setCapabilities({ ...DEFAULT_AGENT_CAPABILITY_PERMISSIONS });
    setError("");
  }, []);

  const openCreateForm = () => {
    resetForm();
    setOpenForm(true);
  };

  const openEditForm = (agent: CustomAgentRecord) => {
    setEditingAgentId(agent.id);
    setSlug(agent.slug);
    setName(agent.name);
    setRole(agent.role);
    setDescription(agent.description);
    setEnabled(agent.enabled);
    setRoutingMode(agent.routingMode);
    setModelId(agent.modelId ?? "");
    setTemperature(agent.temperature ?? 0.3);
    setMaxTokens(agent.maxTokens ?? 2400);
    setSystemPrompt(agent.systemPrompt);
    setAgentsRules(agent.agentsRules ?? "");
    setSkillSlugs(agent.skillSlugs ?? []);
    setMcpServerIds(agent.mcpServerIds ?? []);
    setCapabilities(agent.capabilityPermissions ?? { ...DEFAULT_AGENT_CAPABILITY_PERMISSIONS });
    setError("");
    setOpenForm(true);
  };

  const handleReloadSkills = async () => {
    setReloadingSkills(true);
    try {
      const res = await fetch("/api/skills", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "reload" }),
      });
      const data = (await res.json()) as { ok?: boolean; skills?: SkillManifest[]; error?: string };
      if (!res.ok || !data.ok || !Array.isArray(data.skills)) {
        toast.error(data.error || "Failed to reload skills.");
        return;
      }
      setSkills(data.skills);
      toast.success(`Reloaded ${data.skills.length} skills from disk.`);
    } catch {
      toast.error("Network error reloading skills.");
    } finally {
      setReloadingSkills(false);
    }
  };

  const toggleSkillSelection = (skillSlug: string) => {
    setSkillSlugs((prev) =>
      prev.includes(skillSlug) ? prev.filter((s) => s !== skillSlug) : [...prev, skillSlug],
    );
  };

  const toggleMcpSelection = (serverId: string) => {
    setMcpServerIds((prev) =>
      prev.includes(serverId) ? prev.filter((id) => id !== serverId) : [...prev, serverId],
    );
  };

  const addManualMcpServerId = () => {
    const clean = manualMcpInput.trim();
    if (!clean) return;
    if (!mcpServerIds.includes(clean)) {
      setMcpServerIds((prev) => [...prev, clean]);
    }
    setManualMcpInput("");
  };

  const toggleCapability = (key: keyof AgentCapabilityPermissions) => {
    setCapabilities((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setSaving(true);

    try {
      const payload = {
        ...(editingAgentId ? { id: editingAgentId } : { slug: slug.trim() }),
        name: name.trim(),
        role: role.trim(),
        description: description.trim(),
        enabled,
        routingMode,
        modelId: modelId.trim() || null,
        temperature,
        maxTokens,
        systemPrompt: systemPrompt.trim(),
        agentsRules,
        skillSlugs,
        mcpServerIds,
        capabilityPermissions: capabilities,
        toolPermissions: buildToolPermissionsFromCapabilities(capabilities),
      };

      const res = await fetch("/api/agents/custom", {
        method: editingAgentId ? "PATCH" : "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        agent?: CustomAgentRecord;
        error?: string;
      };
      if (!res.ok || !data.ok || !data.agent) {
        setError(data.error || "Sign in or check validation fields before saving.");
        return;
      }

      if (editingAgentId) {
        setAgents((prev) => prev.map((a) => (a.id === data.agent!.id ? data.agent! : a)));
        toast.success(`Updated "${data.agent.name}" to v${data.agent.activeVersion}`);
      } else {
        setAgents((prev) => [data.agent!, ...prev]);
        toast.success(`Created custom agent "${data.agent.name}" (v${data.agent.activeVersion})`);
      }
      setOpenForm(false);
      resetForm();
    } catch {
      setError("Network error saving custom agent.");
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    const res = await fetch(`/api/agents/custom?id=${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    if (res.ok) {
      setAgents((prev) => prev.filter((a) => a.id !== id));
      if (historyAgent?.id === id) setHistoryAgent(null);
      if (runAgent?.id === id) setRunAgent(null);
      toast.success("Deleted custom agent.");
    } else {
      toast.error("Failed to delete custom agent.");
    }
  };

  const openVersionHistory = async (agent: CustomAgentRecord) => {
    setHistoryAgent(agent);
    setVersions([]);
    setLoadingVersions(true);
    try {
      const res = await fetch(`/api/agents/custom?versions=${encodeURIComponent(agent.id)}`);
      const data = (await res.json()) as {
        ok?: boolean;
        versions?: CustomAgentVersionRecord[];
        error?: string;
      };
      if (!res.ok || !data.ok || !Array.isArray(data.versions)) {
        toast.error(data.error || "Failed to load version history.");
        return;
      }
      setVersions(data.versions);
    } catch {
      toast.error("Network error loading version history.");
    } finally {
      setLoadingVersions(false);
    }
  };

  const handleRollback = async (agentId: string, version: number) => {
    setRollingBackVersion(version);
    try {
      const res = await fetch("/api/agents/custom", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "rollback", agentId, version }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        agent?: CustomAgentRecord;
        error?: string;
      };
      if (!res.ok || !data.ok || !data.agent) {
        toast.error(data.error || "Rollback failed.");
        return;
      }
      setAgents((prev) => prev.map((a) => (a.id === data.agent!.id ? data.agent! : a)));
      setHistoryAgent(data.agent);
      toast.success(`Rolled back "${data.agent.name}" to v${version} (now v${data.agent.activeVersion})`);
      await openVersionHistory(data.agent);
    } catch {
      toast.error("Network error performing rollback.");
    } finally {
      setRollingBackVersion(null);
    }
  };

  const executeAgentRun = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!runAgent || !runPrompt.trim()) return;

    runAbortRef.current?.abort();
    const controller = new AbortController();
    runAbortRef.current = controller;

    setRunning(true);
    setRunOutput("");
    setRunEvents([]);
    setRunError("");

    try {
      const res = await fetch("/api/agents/custom/run", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "text/event-stream, application/json",
        },
        body: JSON.stringify({
          agentId: runAgent.id,
          prompt: runPrompt.trim(),
        }),
        signal: controller.signal,
      });

      const contentType = res.headers.get("content-type") || "";
      if (!res.ok) {
        const errPayload = (await res.json().catch(() => null)) as { error?: string } | null;
        setRunError(
          errPayload?.error ||
            (res.status === 501
              ? "Agent runtime endpoint (/api/agents/custom/run) is scheduled for Milestone M5."
              : `Execution failed with HTTP ${res.status}.`),
        );
        return;
      }

      if (!contentType.includes("text/event-stream") || !res.body) {
        const json = (await res.json().catch(() => null)) as { text?: string; output?: string; error?: string } | null;
        setRunOutput(json?.text || json?.output || JSON.stringify(json ?? {}, null, 2));
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const frames = buffer.split(/\r?\n\r?\n/);
        buffer = frames.pop() ?? "";

        for (const frame of frames) {
          const dataLines = frame
            .split(/\r?\n/)
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).trim());
          if (dataLines.length === 0) continue;
          const payloadStr = dataLines.join("\n");
          if (payloadStr === "[DONE]") continue;

          try {
            const parsed = JSON.parse(payloadStr) as {
              type?: string;
              text?: string;
              delta?: string;
              error?: string;
              summary?: string;
              toolName?: string;
            };
            if (typeof parsed.text === "string") {
              setRunOutput((prev) => prev + parsed.text);
            } else if (typeof parsed.delta === "string") {
              setRunOutput((prev) => prev + parsed.delta);
            } else if (parsed.error) {
              setRunError(parsed.error);
            } else if (parsed.summary || parsed.toolName) {
              setRunEvents((prev) => [
                ...prev.slice(-19),
                parsed.summary || `Tool: ${parsed.toolName}`,
              ]);
            }
          } catch {
            setRunOutput((prev) => prev + payloadStr);
          }
        }
      }
    } catch (err) {
      if ((err as Error).name !== "AbortError") {
        setRunError("Network error streaming custom agent run.");
      }
    } finally {
      setRunning(false);
    }
  };

  const modelOptions = useMemo(() => DEFAULT_MODEL_CATALOG, []);

  return (
    <div className="space-y-4 rounded-xl border border-line bg-panel p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-ink">Custom Agent Studio (Versioned + Skills + MCP)</h3>
          <p className="text-xs text-mist">
            Create, edit, version-rollback, and run user-scoped agents with AGENTS.md rules, hot-loaded skills, MCP bindings, and capability gates.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleReloadSkills()}
            disabled={reloadingSkills}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-void px-3 text-xs font-medium text-mist hover:text-ink disabled:opacity-50"
          >
            <RefreshCw className={`size-3.5 ${reloadingSkills ? "animate-spin" : ""}`} />
            Reload Skills ({skills.length})
          </button>
          <button
            type="button"
            onClick={() => (openForm ? setOpenForm(false) : openCreateForm())}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-accent/40 bg-accent/15 px-3 text-xs font-medium text-ink hover:bg-accent/25"
          >
            <Plus className="size-3.5" />
            {openForm ? "Close Studio" : "New Custom Agent"}
          </button>
        </div>
      </div>

      {agentsMd && agentsMd.files.length > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-void px-3 py-2 text-[11px] text-mist">
          <span>
            Workspace <code className="text-ink">AGENTS.md</code> active:{" "}
            <strong className="text-ink">{agentsMd.files.map((f) => f.relativePath).join(", ")}</strong> (
            {agentsMd.buildCommands.length} commands, {agentsMd.conventions.length} conventions,{" "}
            {agentsMd.prohibitedActions.length} prohibitions)
          </span>
        </div>
      ) : null}

      {openForm ? (
        <form
          onSubmit={(e) => void submit(e)}
          className="space-y-4 rounded-xl border border-line bg-void p-4 text-xs"
        >
          <div className="flex items-center justify-between border-b border-line pb-2">
            <span className="font-semibold text-ink">
              {editingAgentId ? `Edit Agent · /${slug}` : "Create Custom Agent"}
            </span>
            <label className="inline-flex items-center gap-2 text-[11px] text-mist">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
              />
              Enabled
            </label>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <label className="space-y-1">
              <span className="font-mono text-[10px] text-dim uppercase">Slug</span>
              <input
                value={slug}
                disabled={Boolean(editingAgentId)}
                onChange={(e) => setSlug(e.target.value)}
                placeholder="a11y-reviewer"
                className="h-8 w-full rounded border border-line bg-panel px-2 text-xs text-ink outline-none focus:border-accent disabled:opacity-60"
              />
            </label>
            <label className="space-y-1">
              <span className="font-mono text-[10px] text-dim uppercase">Display Name</span>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Accessibility Auditor"
                className="h-8 w-full rounded border border-line bg-panel px-2 text-xs text-ink outline-none focus:border-accent"
              />
            </label>
            <label className="space-y-1">
              <span className="font-mono text-[10px] text-dim uppercase">Role Title</span>
              <input
                value={role}
                onChange={(e) => setRole(e.target.value)}
                className="h-8 w-full rounded border border-line bg-panel px-2 text-xs text-ink outline-none focus:border-accent"
              />
            </label>
          </div>

          <label className="block space-y-1">
            <span className="font-mono text-[10px] text-dim uppercase">Short Description</span>
            <input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Reviews WCAG landmarks, 4px/8px grid alignment, and keyboard accessibility"
              className="h-8 w-full rounded border border-line bg-panel px-2 text-xs text-ink outline-none focus:border-accent"
            />
          </label>

          {/* Model Routing & Sampling */}
          <div className="grid gap-3 rounded-lg border border-line bg-panel p-3 sm:grid-cols-4">
            <label className="space-y-1">
              <span className="inline-flex items-center gap-1 font-mono text-[10px] text-dim uppercase">
                <Sliders className="size-3" /> Routing Mode
              </span>
              <select
                value={routingMode}
                onChange={(e) => setRoutingMode(e.target.value as RoutingMode)}
                className="h-8 w-full rounded border border-line bg-void px-2 text-xs text-ink outline-none focus:border-accent"
              >
                <option value="smart">Smart</option>
                <option value="quality">Quality</option>
                <option value="budget">Budget</option>
                <option value="expert">Expert</option>
                <option value="fallback">Fallback</option>
              </select>
            </label>
            <label className="space-y-1 sm:col-span-1">
              <span className="font-mono text-[10px] text-dim uppercase">Model Override</span>
              <input
                list="thryvexa-custom-agent-models"
                value={modelId}
                onChange={(e) => setModelId(e.target.value)}
                placeholder="Auto (user default)"
                className="h-8 w-full rounded border border-line bg-void px-2 font-mono text-xs text-ink outline-none focus:border-accent"
              />
              <datalist id="thryvexa-custom-agent-models">
                {modelOptions.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </datalist>
            </label>
            <label className="space-y-1">
              <span className="font-mono text-[10px] text-dim uppercase">Temperature ({temperature})</span>
              <input
                type="number"
                min={0}
                max={2}
                step={0.1}
                value={temperature}
                onChange={(e) => setTemperature(Number(e.target.value) || 0)}
                className="h-8 w-full rounded border border-line bg-void px-2 font-mono text-xs text-ink outline-none focus:border-accent"
              />
            </label>
            <label className="space-y-1">
              <span className="font-mono text-[10px] text-dim uppercase">Max Tokens</span>
              <input
                type="number"
                min={128}
                max={65536}
                step={128}
                value={maxTokens}
                onChange={(e) => setMaxTokens(Number(e.target.value) || 2400)}
                className="h-8 w-full rounded border border-line bg-void px-2 font-mono text-xs text-ink outline-none focus:border-accent"
              />
            </label>
          </div>

          <div className="grid gap-3 md:grid-cols-2">
            <label className="block space-y-1">
              <span className="font-mono text-[10px] text-dim uppercase">System Instructions</span>
              <textarea
                rows={4}
                value={systemPrompt}
                onChange={(e) => setSystemPrompt(e.target.value)}
                className="w-full rounded border border-line bg-panel p-2 font-mono text-xs text-ink outline-none focus:border-accent"
              />
            </label>
            <label className="block space-y-1">
              <span className="font-mono text-[10px] text-dim uppercase">
                Agent Rules (AGENTS.md Overrides)
              </span>
              <textarea
                rows={4}
                value={agentsRules}
                onChange={(e) => setAgentsRules(e.target.value)}
                placeholder="Optional project/domain rules injected alongside workspace AGENTS.md..."
                className="w-full rounded border border-line bg-panel p-2 font-mono text-xs text-ink outline-none focus:border-accent"
              />
            </label>
          </div>

          {/* Skills Multi-Select */}
          <div className="space-y-2 rounded-lg border border-line bg-panel p-3">
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 font-mono text-[10px] text-dim uppercase">
                <Wrench className="size-3 text-accent" /> Assigned Skills ({skillSlugs.length} selected)
              </span>
            </div>
            {skills.length === 0 ? (
              <p className="text-[11px] text-mist">No skills discovered yet.</p>
            ) : (
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {skills.map((skill) => {
                  const selected = skillSlugs.includes(skill.slug);
                  return (
                    <button
                      key={skill.slug}
                      type="button"
                      onClick={() => toggleSkillSelection(skill.slug)}
                      aria-pressed={selected}
                      className={`flex flex-col gap-0.5 rounded-lg border px-2.5 py-2 text-left transition-colors ${
                        selected
                          ? "border-accent bg-accent/15 text-ink"
                          : "border-line bg-void text-mist hover:text-ink"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-medium text-ink">{skill.name}</span>
                        <span className="rounded border border-line bg-panel px-1 py-0.5 font-mono text-[9px] uppercase">
                          {skill.sourceType}
                        </span>
                      </div>
                      <span className="truncate font-mono text-[10px] text-dim">
                        {skill.slug} · {skill.category}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* MCP Server Binding */}
          <div className="space-y-2 rounded-lg border border-line bg-panel p-3">
            <span className="inline-flex items-center gap-1.5 font-mono text-[10px] text-dim uppercase">
              <Server className="size-3 text-accent" /> Bound MCP Servers ({mcpServerIds.length})
            </span>
            {mcpServers.length > 0 ? (
              <div className="flex flex-wrap gap-2">
                {mcpServers.map((srv) => {
                  const bound = mcpServerIds.includes(srv.id);
                  return (
                    <button
                      key={srv.id}
                      type="button"
                      onClick={() => toggleMcpSelection(srv.id)}
                      aria-pressed={bound}
                      className={`rounded-lg border px-2.5 py-1 text-xs ${
                        bound
                          ? "border-accent bg-accent/15 text-ink"
                          : "border-line bg-void text-mist hover:text-ink"
                      }`}
                    >
                      {srv.name} ({srv.transport})
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <input
                  value={manualMcpInput}
                  onChange={(e) => setManualMcpInput(e.target.value)}
                  placeholder="Enter MCP server ID (e.g. mcp_github)"
                  className="h-8 flex-1 rounded border border-line bg-void px-2 font-mono text-xs text-ink outline-none focus:border-accent"
                />
                <button
                  type="button"
                  onClick={addManualMcpServerId}
                  className="h-8 rounded border border-line bg-void px-3 text-xs text-ink hover:bg-raised"
                >
                  Bind ID
                </button>
              </div>
            )}
            {mcpServerIds.length > 0 && mcpServers.length === 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {mcpServerIds.map((id) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => toggleMcpSelection(id)}
                    className="rounded border border-accent/40 bg-accent/10 px-2 py-0.5 font-mono text-[10px] text-ink"
                  >
                    {id} ×
                  </button>
                ))}
              </div>
            ) : null}
          </div>

          {/* Capability Permissions */}
          <div className="space-y-2 rounded-lg border border-line bg-panel p-3">
            <span className="inline-flex items-center gap-1.5 font-mono text-[10px] text-dim uppercase">
              <ShieldCheck className="size-3 text-ok" /> Tool & Capability Permissions
            </span>
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
              {CAPABILITY_OPTIONS.map((cap) => (
                <label
                  key={cap.key}
                  className="flex cursor-pointer items-start gap-2 rounded-lg border border-line bg-void p-2"
                >
                  <input
                    type="checkbox"
                    checked={capabilities[cap.key]}
                    onChange={() => toggleCapability(cap.key)}
                    className="mt-0.5"
                  />
                  <span>
                    <span className="block text-[11px] font-medium text-ink">{cap.label}</span>
                    <span className="block text-[10px] text-dim">{cap.hint}</span>
                  </span>
                </label>
              ))}
            </div>
          </div>

          {error ? <div className="text-danger">{error}</div> : null}

          <div className="flex items-center gap-2">
            <button
              type="submit"
              disabled={saving}
              className="h-8 rounded-lg bg-accent px-4 text-xs font-medium text-white hover:opacity-90 disabled:opacity-50"
            >
              {saving ? "Saving..." : editingAgentId ? "Save New Version" : "Create Custom Agent"}
            </button>
            <button
              type="button"
              onClick={() => {
                setOpenForm(false);
                resetForm();
              }}
              className="h-8 rounded-lg border border-line bg-panel px-3 text-xs text-mist hover:text-ink"
            >
              Cancel
            </button>
          </div>
        </form>
      ) : null}

      {loading ? (
        <div className="text-xs text-mist">Loading custom agents...</div>
      ) : agents.length === 0 ? (
        <div className="rounded-lg border border-dashed border-line bg-void p-4 text-xs text-mist">
          No user custom agents saved yet. Create one above to persist versioned prompts, AGENTS.md rules, assigned skills, MCP servers, and capability permissions.
        </div>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {agents.map((a) => (
            <div
              key={a.id}
              className="flex flex-col justify-between gap-3 rounded-lg border border-line bg-void p-3"
            >
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-ink">
                    <Bot className="size-3.5 text-accent" />
                    <span>{a.name}</span>
                    {!a.enabled ? (
                      <span className="rounded border border-line px-1.5 py-0.5 font-mono text-[9px] text-dim">
                        disabled
                      </span>
                    ) : null}
                  </div>
                  <span className="rounded border border-line bg-panel px-1.5 py-0.5 font-mono text-[10px] text-dim tabular-nums">
                    v{a.activeVersion} · {a.routingMode}
                    {a.modelId ? ` (${a.modelId})` : ""}
                  </span>
                </div>
                <div className="font-mono text-[10px] text-accent">
                  /{a.slug} — {a.role}
                </div>
                {a.description ? <p className="text-xs text-mist">{a.description}</p> : null}

                <div className="flex flex-wrap gap-1 pt-1">
                  {a.skillSlugs.map((s) => (
                    <span
                      key={s}
                      className="rounded border border-accent/30 bg-accent/10 px-1.5 py-0.5 font-mono text-[10px] text-ink"
                    >
                      skill:{s}
                    </span>
                  ))}
                  {a.mcpServerIds.map((m) => (
                    <span
                      key={m}
                      className="rounded border border-line bg-panel px-1.5 py-0.5 font-mono text-[10px] text-mist"
                    >
                      mcp:{m}
                    </span>
                  ))}
                  {a.agentsRules ? (
                    <span className="rounded border border-line bg-panel px-1.5 py-0.5 font-mono text-[10px] text-ok">
                      AGENTS rules
                    </span>
                  ) : null}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-2 text-[10px] text-dim">
                <span className="inline-flex items-center gap-1">
                  <ShieldCheck className="size-3 text-ok" />
                  {Object.entries(a.capabilityPermissions ?? DEFAULT_AGENT_CAPABILITY_PERMISSIONS)
                    .filter(([, v]) => v)
                    .map(([k]) => k)
                    .join(", ") || "restricted"}
                </span>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setRunAgent(a);
                      setRunOutput("");
                      setRunEvents([]);
                      setRunError("");
                    }}
                    className="inline-flex items-center gap-1 rounded border border-accent/40 bg-accent/15 px-2 py-1 text-[11px] font-medium text-ink hover:bg-accent/25"
                  >
                    <Play className="size-3" /> Run Agent
                  </button>
                  <button
                    type="button"
                    onClick={() => openEditForm(a)}
                    className="inline-flex items-center gap-1 rounded border border-line bg-panel px-2 py-1 text-[11px] text-mist hover:text-ink"
                  >
                    <Pencil className="size-3" /> Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => void openVersionHistory(a)}
                    className="inline-flex items-center gap-1 rounded border border-line bg-panel px-2 py-1 text-[11px] text-mist hover:text-ink"
                  >
                    <History className="size-3" /> History
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDelete(a.id)}
                    aria-label={`Delete custom agent ${a.name}`}
                    className="inline-flex items-center gap-1 px-1 py-1 text-[11px] text-danger hover:underline"
                  >
                    <Trash2 className="size-3" /> Delete
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Version History & Rollback Drawer */}
      {historyAgent ? (
        <div className="space-y-3 rounded-xl border border-line bg-void p-4">
          <div className="flex items-center justify-between gap-2 border-b border-line pb-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-ink">
              <History className="size-4 text-accent" />
              <span>
                Version History — {historyAgent.name} (active v{historyAgent.activeVersion})
              </span>
            </div>
            <button
              type="button"
              onClick={() => setHistoryAgent(null)}
              className="text-xs text-mist hover:text-ink"
            >
              Close
            </button>
          </div>
          {loadingVersions ? (
            <div className="text-xs text-mist">Loading version snapshots...</div>
          ) : versions.length === 0 ? (
            <div className="text-xs text-mist">No versions found.</div>
          ) : (
            <div className="space-y-2">
              {versions.map((ver) => (
                <div
                  key={ver.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-panel p-3 text-xs"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
                      <span className="font-semibold text-ink">v{ver.version}</span>
                      {ver.version === historyAgent.activeVersion ? (
                        <span className="rounded bg-ok/15 px-1.5 py-0.5 text-[10px] text-ok">
                          active
                        </span>
                      ) : null}
                      <span className="text-dim">
                        {ver.routingMode}
                        {ver.modelId ? ` · ${ver.modelId}` : ""} · temp {ver.temperature} ·{" "}
                        {ver.maxTokens} tok
                      </span>
                    </div>
                    <p className="truncate text-[11px] text-mist">{ver.systemPrompt}</p>
                    <div className="font-mono text-[10px] text-dim">
                      {ver.skillSlugs.length} skills · {ver.mcpServerIds.length} MCP servers ·{" "}
                      {new Date(ver.createdAt).toLocaleString()}
                    </div>
                  </div>
                  {ver.version !== historyAgent.activeVersion ? (
                    <button
                      type="button"
                      disabled={rollingBackVersion === ver.version}
                      onClick={() => void handleRollback(historyAgent.id, ver.version)}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-void px-3 text-xs font-medium text-ink hover:bg-raised disabled:opacity-50"
                    >
                      <RotateCcw className="size-3.5" />
                      {rollingBackVersion === ver.version
                        ? "Rolling back..."
                        : `Rollback to v${ver.version}`}
                    </button>
                  ) : null}
                </div>
              ))}
            </div>
          )}
        </div>
      ) : null}

      {/* Direct Custom Agent Runner */}
      {runAgent ? (
        <div className="space-y-3 rounded-xl border border-accent/40 bg-void p-4">
          <div className="flex items-center justify-between gap-2 border-b border-line pb-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-ink">
              <Sparkles className="size-4 text-accent" />
              <span>
                Run Custom Agent — {runAgent.name} (v{runAgent.activeVersion})
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                runAbortRef.current?.abort();
                setRunAgent(null);
              }}
              className="text-xs text-mist hover:text-ink"
            >
              Close
            </button>
          </div>
          <form onSubmit={(e) => void executeAgentRun(e)} className="flex flex-col gap-2 sm:flex-row">
            <input
              value={runPrompt}
              onChange={(e) => setRunPrompt(e.target.value)}
              placeholder={`Ask ${runAgent.name} to inspect, review, or implement a task...`}
              className="h-9 flex-1 rounded-lg border border-line bg-panel px-3 text-xs text-ink outline-none focus:border-accent"
            />
            {running ? (
              <button
                type="button"
                onClick={() => runAbortRef.current?.abort()}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-danger/40 bg-danger/10 px-4 text-xs font-medium text-danger"
              >
                <Square className="size-3.5" /> Stop
              </button>
            ) : (
              <button
                type="submit"
                disabled={!runPrompt.trim()}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-accent px-4 text-xs font-medium text-white hover:opacity-90 disabled:opacity-50"
              >
                <Play className="size-3.5" /> Execute
              </button>
            )}
          </form>

          {runEvents.length > 0 ? (
            <div className="space-y-1 rounded-lg border border-line bg-panel p-2 font-mono text-[11px] text-mist">
              {runEvents.map((ev, idx) => (
                <div key={`${idx}-${ev}`}>• {ev}</div>
              ))}
            </div>
          ) : null}

          {runError ? (
            <div className="rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger">
              {runError}
            </div>
          ) : null}

          {runOutput ? (
            <pre className="max-h-72 overflow-y-auto rounded-lg border border-line bg-panel p-3 font-mono text-xs whitespace-pre-wrap text-ink">
              {runOutput}
            </pre>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
