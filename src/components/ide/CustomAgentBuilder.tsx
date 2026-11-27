import { useCallback, useEffect, useState } from "react";
import { Bot, Plus, ShieldCheck, Trash2 } from "lucide-react";
import { toast } from "sonner";
import type { CustomAgentRecord } from "@/modules/agents/custom-agents.server";
import type { RoutingMode } from "@/modules/model-gateway/types";

export function CustomAgentBuilder() {
  const [agents, setAgents] = useState<CustomAgentRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [openForm, setOpenForm] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const [slug, setSlug] = useState("");
  const [name, setName] = useState("");
  const [role, setRole] = useState("Specialist Engineer");
  const [description, setDescription] = useState("");
  const [routingMode, setRoutingMode] = useState<RoutingMode>("smart");
  const [systemPrompt, setSystemPrompt] = useState(
    "You inspect TypeScript modules carefully and propose minimal, type-safe patches verified against tests.",
  );
  const [allowWrite, setAllowWrite] = useState(false);
  const [allowTerminal, setAllowTerminal] = useState(true);

  const loadAgents = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/agents/custom");
      if (!res.ok) return;
      const data = (await res.json()) as { ok?: boolean; agents?: CustomAgentRecord[] };
      if (data.ok && Array.isArray(data.agents)) {
        setAgents(data.agents);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAgents();
  }, [loadAgents]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setSaving(true);
    try {
      const toolPermissions = [
        { toolName: "workspace_read", allowed: true, requiresApproval: false },
        ...(allowWrite ? [{ toolName: "workspace_write", allowed: true, requiresApproval: true }] : []),
        ...(allowTerminal ? [{ toolName: "terminal_build_test", allowed: true, requiresApproval: false }] : []),
      ];
      const res = await fetch("/api/agents/custom", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          slug: slug.trim(),
          name: name.trim(),
          role: role.trim(),
          description: description.trim(),
          routingMode,
          systemPrompt: systemPrompt.trim(),
          toolPermissions,
        }),
      });
      const data = (await res.json()) as { ok?: boolean; agent?: CustomAgentRecord; error?: string };
      if (!res.ok || !data.ok || !data.agent) {
        setError(data.error || "Sign in or check validation fields before saving.");
        return;
      }
      setAgents((prev) => [data.agent!, ...prev]);
      setSlug("");
      setName("");
      setDescription("");
      setOpenForm(false);
      toast.success(`Saved custom agent "${data.agent.name}" (v${data.agent.activeVersion})`);
    } catch {
      setError("Network error creating custom agent.");
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    const res = await fetch(`/api/agents/custom?id=${encodeURIComponent(id)}`, { method: "DELETE" });
    if (res.ok) {
      setAgents((prev) => prev.filter((a) => a.id !== id));
      toast.success("Deleted custom agent.");
    }
  };

  return (
    <div className="space-y-4 rounded-xl border border-line bg-panel p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-ink">User Custom Agents (DB Versioned)</h3>
          <p className="text-xs text-mist">
            Persisted in PostgreSQL (`ide_agents` + `ide_agent_versions`) with strict per-user isolation and tool scopes.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setOpenForm((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded-lg border border-accent/40 bg-accent/15 px-3 py-1.5 text-xs font-medium text-ink hover:bg-accent/25"
        >
          <Plus className="size-3.5" />
          {openForm ? "Close Builder" : "New Custom Agent"}
        </button>
      </div>

      {openForm ? (
        <form onSubmit={(e) => void submit(e)} className="space-y-3 rounded-lg border border-line bg-void p-3 text-xs">
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="space-y-1">
              <span className="font-mono text-[10px] text-dim uppercase">Slug</span>
              <input
                value={slug}
                onChange={(e) => setSlug(e.target.value)}
                placeholder="a11y-reviewer"
                className="h-8 w-full rounded border border-line bg-panel px-2 text-xs text-ink outline-none focus:border-accent"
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
              <span className="font-mono text-[10px] text-dim uppercase">Routing Mode</span>
              <select
                value={routingMode}
                onChange={(e) => setRoutingMode(e.target.value as RoutingMode)}
                className="h-8 w-full rounded border border-line bg-panel px-2 text-xs text-ink outline-none focus:border-accent"
              >
                <option value="smart">Smart</option>
                <option value="quality">Quality</option>
                <option value="budget">Budget</option>
                <option value="expert">Expert</option>
                <option value="fallback">Fallback</option>
              </select>
            </label>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1">
              <span className="font-mono text-[10px] text-dim uppercase">Role Title</span>
              <input
                value={role}
                onChange={(e) => setRole(e.target.value)}
                className="h-8 w-full rounded border border-line bg-panel px-2 text-xs text-ink outline-none focus:border-accent"
              />
            </label>
            <label className="space-y-1">
              <span className="font-mono text-[10px] text-dim uppercase">Short Description</span>
              <input
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Reviews WCAG landmarks and semantic markup"
                className="h-8 w-full rounded border border-line bg-panel px-2 text-xs text-ink outline-none focus:border-accent"
              />
            </label>
          </div>
          <label className="block space-y-1">
            <span className="font-mono text-[10px] text-dim uppercase">System Instructions</span>
            <textarea
              rows={3}
              value={systemPrompt}
              onChange={(e) => setSystemPrompt(e.target.value)}
              className="w-full rounded border border-line bg-panel p-2 text-xs text-ink outline-none focus:border-accent"
            />
          </label>
          <div className="flex flex-wrap items-center gap-4 text-[11px] text-mist">
            <label className="inline-flex items-center gap-1.5">
              <input type="checkbox" checked={allowTerminal} onChange={(e) => setAllowTerminal(e.target.checked)} />
              Allow safe build/test verification
            </label>
            <label className="inline-flex items-center gap-1.5">
              <input type="checkbox" checked={allowWrite} onChange={(e) => setAllowWrite(e.target.checked)} />
              Allow atomic workspace writes (approval gated)
            </label>
          </div>
          {error ? <div className="text-danger">{error}</div> : null}
          <button
            type="submit"
            disabled={saving}
            className="rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-white hover:opacity-90 disabled:opacity-50"
          >
            {saving ? "Saving..." : "Save Custom Agent"}
          </button>
        </form>
      ) : null}

      {loading ? (
        <div className="text-xs text-mist">Loading custom agents...</div>
      ) : agents.length === 0 ? (
        <div className="rounded-lg border border-dashed border-line bg-void p-3 text-xs text-mist">
          No user custom agents saved yet. Create one above to persist versioned prompts and scoped tool permissions.
        </div>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {agents.map((a) => (
            <div key={a.id} className="flex flex-col justify-between gap-2 rounded-lg border border-line bg-void p-3">
              <div>
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-ink">
                    <Bot className="size-3.5 text-accent" />
                    <span>{a.name}</span>
                  </div>
                  <span className="rounded border border-line bg-panel px-1.5 py-0.5 font-mono text-[10px] text-dim">
                    v{a.activeVersion} · {a.routingMode}
                  </span>
                </div>
                <div className="mt-0.5 font-mono text-[10px] text-accent">/{a.slug} — {a.role}</div>
                {a.description ? <p className="mt-1 text-xs text-mist">{a.description}</p> : null}
              </div>
              <div className="flex items-center justify-between gap-2 border-t border-line pt-2 text-[10px] text-dim">
                <span className="inline-flex items-center gap-1">
                  <ShieldCheck className="size-3 text-ok" />
                  {a.toolPermissions.map((t) => t.toolName).join(", ") || "read-only"}
                </span>
                <button
                  type="button"
                  onClick={() => void handleDelete(a.id)}
                  aria-label={`Delete custom agent ${a.name}`}
                  className="inline-flex items-center gap-1 text-danger hover:underline"
                >
                  <Trash2 className="size-3" /> Delete
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
