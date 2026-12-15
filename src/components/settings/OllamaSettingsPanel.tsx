import { useEffect, useState } from "react";
import {
  Activity,
  CheckCircle2,
  Cpu,
  Download,
  RefreshCw,
  Save,
  Trash2,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { MODELS } from "@/lib/models";
import { usePreferencesStore } from "@/lib/preferences-store";
import { cn } from "@/lib/utils";
import { SPECIALIZED_AGENTS } from "@/modules/agents/catalog";
import type { OllamaRunningModelInfo, ProviderModelInfo } from "@/modules/model-gateway/provider";
import type { FallbackPolicy } from "@/modules/model-gateway/types";

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return "Cloud / Manifest";
  const gb = bytes / (1024 * 1024 * 1024);
  if (gb >= 1) return `${gb.toFixed(1)} GB`;
  return `${Math.round(bytes / (1024 * 1024))} MB`;
}

export function OllamaSettingsPanel() {
  const prefs = usePreferencesStore((s) => s.preferences);
  const updatePreferences = usePreferencesStore((s) => s.updatePreferences);
  const saving = usePreferencesStore((s) => s.saving);

  const [baseUrlInput, setBaseUrlInput] = useState(prefs.ollamaBaseUrl || "http://127.0.0.1:11434");
  const [testing, setTesting] = useState(false);
  const [connStatus, setConnStatus] = useState<{
    ok: boolean;
    version?: string;
    latencyMs?: number;
    error?: string;
  } | null>(null);
  const [models, setModels] = useState<ProviderModelInfo[]>([]);
  const [runningModels, setRunningModels] = useState<OllamaRunningModelInfo[]>([]);
  const [pullName, setPullName] = useState("nomic-embed-text");
  const [pulling, setPulling] = useState(false);
  const [deletingModel, setDeletingModel] = useState<string | null>(null);
  const [pullProgress, setPullProgress] = useState<{ status: string; percent?: number } | null>(null);

  const fallbackPolicy: FallbackPolicy = prefs.fallbackPolicy ?? "auto";

  useEffect(() => {
    setBaseUrlInput(prefs.ollamaBaseUrl || "http://127.0.0.1:11434");
  }, [prefs.ollamaBaseUrl]);

  const testConnection = async (saveUrl = true) => {
    const clean = baseUrlInput.trim() || "http://127.0.0.1:11434";
    if (!clean.startsWith("http://") && !clean.startsWith("https://")) {
      setConnStatus({ ok: false, error: "Base URL must begin with http:// or https://" });
      toast.error("Invalid Ollama Base URL");
      return;
    }
    setTesting(true);
    try {
      if (saveUrl) {
        await updatePreferences({ ollamaBaseUrl: clean });
      }
      const res = await fetch("/api/ollama", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "test", baseUrl: clean }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        version?: string;
        latencyMs?: number;
        models?: ProviderModelInfo[];
        runningModels?: OllamaRunningModelInfo[];
        error?: string;
      };
      if (!res.ok || !data.ok) {
        setConnStatus({ ok: false, latencyMs: data.latencyMs, error: data.error || "Connection failed" });
        setModels([]);
        setRunningModels([]);
        toast.error(data.error || "Ollama unreachable");
        return;
      }
      setConnStatus({
        ok: true,
        version: data.version,
        latencyMs: data.latencyMs,
      });
      setModels(Array.isArray(data.models) ? data.models : []);
      setRunningModels(Array.isArray(data.runningModels) ? data.runningModels : []);
      toast.success(`Ollama connected (${data.version ?? "ok"}, ${data.latencyMs ?? 0}ms)`);
    } catch {
      setConnStatus({ ok: false, error: "Ollama not running or network error." });
    } finally {
      setTesting(false);
    }
  };

  useEffect(() => {
    void testConnection(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handlePull = async () => {
    const clean = pullName.trim();
    if (!clean || pulling) return;
    setPulling(true);
    setPullProgress({ status: `Starting pull for ${clean}…`, percent: 0 });
    try {
      const res = await fetch("/api/ollama", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "pull",
          baseUrl: baseUrlInput.trim(),
          model: clean,
          stream: true,
        }),
      });
      if (!res.ok || !res.body) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        toast.error(err.error || `Failed to pull ${clean}`);
        setPullProgress(null);
        return;
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const blocks = buffer.split("\n\n");
        buffer = blocks.pop() ?? "";
        for (const block of blocks) {
          const line = block.trim();
          if (!line.startsWith("data:")) continue;
          try {
            const ev = JSON.parse(line.slice(5).trim()) as {
              type?: string;
              status?: string;
              percent?: number;
              error?: string;
            };
            if (ev.type === "error") {
              toast.error(ev.error || `Pull failed for ${clean}`);
              setPullProgress(null);
            } else if (ev.type === "done") {
              setPullProgress({ status: `Ready: ${clean}`, percent: 100 });
              toast.success(`Pulled ${clean}`);
              void testConnection(false);
            } else {
              setPullProgress({
                status: ev.status || "downloading",
                percent: ev.percent,
              });
            }
          } catch {
            /* ignore */
          }
        }
      }
    } finally {
      setPulling(false);
    }
  };

  const handleDeleteModel = async (modelName: string) => {
    if (!modelName || deletingModel) return;
    setDeletingModel(modelName);
    try {
      const cleanUrl = baseUrlInput.trim() || "http://127.0.0.1:11434";
      const res = await fetch(
        `/api/ollama?model=${encodeURIComponent(modelName)}&baseUrl=${encodeURIComponent(cleanUrl)}`,
        { method: "DELETE" },
      );
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        toast.error(data.error || `Failed to delete ${modelName}`);
        return;
      }
      toast.success(`Deleted local model ${modelName}`);
      if (prefs.ollamaDefaultModel === `ollama:${modelName}` || prefs.ollamaDefaultModel === modelName) {
        await updatePreferences({ ollamaDefaultModel: "" });
      }
      await testConnection(false);
    } finally {
      setDeletingModel(null);
    }
  };

  const allAvailableOptions = [
    ...models.map((m) => ({ id: `ollama:${m.name}`, label: `Ollama · ${m.name}` })),
    ...MODELS.map((m) => ({ id: m.id, label: `${m.name} (${m.vendor})` })),
  ];

  return (
    <div className="space-y-5">
      <div>
        <h3 className="text-sm font-semibold text-ink">Models & Local Ollama Engine</h3>
        <p className="mt-1 max-w-2xl text-xs text-mist">
          Configure local Ollama endpoint (proxied securely via backend), inspect VRAM-loaded and installed models,
          pull or delete local weights, set hybrid fallback policy, and assign per-role agent overrides.
        </p>
      </div>

      {/* Base URL + Test Connection */}
      <div className="space-y-3 rounded-2xl border border-line bg-void p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-medium text-ink">
            <Cpu className="size-4 text-accent" />
            <span>Ollama Server Connection</span>
          </div>
          {connStatus ? (
            <span
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium",
                connStatus.ok ? "bg-ok/15 text-ok" : "bg-danger/15 text-danger",
              )}
            >
              {connStatus.ok ? <CheckCircle2 className="size-3.5" /> : <XCircle className="size-3.5" />}
              {connStatus.ok
                ? `Connected · v${connStatus.version ?? "ok"} · ${connStatus.latencyMs ?? 0}ms`
                : "Disconnected"}
            </span>
          ) : null}
        </div>

        <div className="flex flex-col gap-2 sm:flex-row">
          <input
            value={baseUrlInput}
            onChange={(e) => setBaseUrlInput(e.target.value)}
            placeholder="http://127.0.0.1:11434"
            aria-label="Ollama Base URL"
            className="h-10 min-w-0 flex-1 rounded-lg border border-line bg-panel px-3 font-mono text-xs text-ink outline-none focus:border-accent"
          />
          <Button variant="primary" disabled={testing} onClick={() => void testConnection(true)}>
            <RefreshCw className={cn("mr-1.5 size-3.5", testing && "animate-spin")} />
            {testing ? "Testing…" : "Test Connection"}
          </Button>
        </div>

        {connStatus && !connStatus.ok && connStatus.error ? (
          <p className="rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger">
            {connStatus.error}
          </p>
        ) : null}
      </div>

      {/* Running Models in VRAM (/api/ps) */}
      <div className="space-y-2 rounded-2xl border border-line bg-void p-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-xs font-medium text-ink">
            <Activity className="size-4 text-accent" />
            <span>Running Models in Memory / VRAM ({runningModels.length})</span>
          </div>
          <span className="text-[11px] text-dim">Detected via /api/ps</span>
        </div>
        {runningModels.length === 0 ? (
          <p className="text-xs text-dim">No Ollama models currently resident in VRAM/RAM.</p>
        ) : (
          <div className="space-y-1.5">
            {runningModels.map((rm) => (
              <div
                key={rm.name}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-ok/30 bg-panel px-3 py-2 text-xs"
              >
                <div className="min-w-0">
                  <div className="font-mono font-medium text-ink">{rm.name}</div>
                  <div className="mt-0.5 flex flex-wrap gap-2 text-[10px] text-mist">
                    <span>Total {formatBytes(rm.sizeBytes)}</span>
                    <span className="text-ok">VRAM {formatBytes(rm.sizeVramBytes)}</span>
                    {rm.parameterSize ? <span>{rm.parameterSize}</span> : null}
                    {rm.quantization ? <span>{rm.quantization}</span> : null}
                    {rm.contextLength ? <span>ctx {rm.contextLength}</span> : null}
                  </div>
                </div>
                {rm.expiresAt ? (
                  <span className="font-mono text-[10px] text-dim">
                    until {new Date(rm.expiresAt).toLocaleTimeString()}
                  </span>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Pull Model */}
      <div className="space-y-2.5 rounded-2xl border border-line bg-void p-4">
        <div className="text-xs font-medium text-ink">Pull Ollama Model</div>
        <div className="flex flex-col gap-2 sm:flex-row">
          <input
            value={pullName}
            onChange={(e) => setPullName(e.target.value)}
            placeholder="e.g. nomic-embed-text, qwen2.5-coder:7b"
            className="h-9 min-w-0 flex-1 rounded-lg border border-line bg-panel px-3 font-mono text-xs text-ink outline-none focus:border-accent"
          />
          <Button variant="subtle" disabled={!pullName.trim() || pulling} onClick={() => void handlePull()}>
            <Download className="mr-1.5 size-3.5" />
            {pulling ? "Pulling…" : "Pull Model"}
          </Button>
        </div>
        {pullProgress ? (
          <div className="space-y-1">
            <div className="flex justify-between text-[11px] text-mist">
              <span className="truncate">{pullProgress.status}</span>
              {typeof pullProgress.percent === "number" ? <span>{pullProgress.percent}%</span> : null}
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-raised">
              <div
                className="h-full bg-accent transition-all"
                style={{ width: `${pullProgress.percent ?? 20}%` }}
              />
            </div>
          </div>
        ) : null}
      </div>

      {/* Installed Models */}
      <div className="space-y-2 rounded-2xl border border-line bg-void p-4">
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium text-ink">Installed Ollama Models ({models.length})</span>
          <span className="text-[11px] text-dim">Detected via /api/tags & /api/show</span>
        </div>
        {models.length === 0 ? (
          <p className="text-xs text-dim">No local Ollama models detected yet. Start Ollama or pull a model above.</p>
        ) : (
          <div className="space-y-1.5">
            {models.map((m) => {
              const selected = prefs.ollamaDefaultModel === `ollama:${m.name}` || prefs.ollamaDefaultModel === m.name;
              const isDeleting = deletingModel === m.name;
              return (
                <div
                  key={m.name}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-panel px-3 py-2 text-xs"
                >
                  <div className="min-w-0">
                    <div className="font-mono font-medium text-ink">{m.name}</div>
                    <div className="mt-0.5 flex flex-wrap gap-2 text-[10px] text-dim">
                      <span>{formatBytes(m.sizeBytes)}</span>
                      <span>ctx {m.contextLength ?? 8192}</span>
                      {m.capabilities.tools ? <span className="text-ok">tools</span> : <span className="text-amber">json-fallback</span>}
                      {m.capabilities.thinking ? <span className="text-accent">thinking</span> : null}
                      {m.capabilities.embedding ? <span className="text-violet">embed</span> : null}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Button
                      variant={selected ? "primary" : "subtle"}
                      size="sm"
                      onClick={() => void updatePreferences({ ollamaDefaultModel: `ollama:${m.name}` })}
                    >
                      {selected ? "Default" : "Use Default"}
                    </Button>
                    <button
                      type="button"
                      disabled={isDeleting}
                      onClick={() => void handleDeleteModel(m.name)}
                      aria-label={`Delete model ${m.name}`}
                      className="inline-flex h-7 items-center gap-1 rounded-md border border-line px-2 text-[11px] text-mist hover:border-danger/40 hover:text-danger disabled:opacity-40"
                    >
                      <Trash2 className="size-3" />
                      {isDeleting ? "Deleting…" : "Delete"}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Parameters & Fallback */}
      <div className="space-y-3 rounded-2xl border border-line bg-void p-4">
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium text-ink">Runtime & Hybrid Fallback Parameters</span>
          {saving ? <span className="inline-flex items-center gap-1 text-[11px] text-accent"><Save className="size-3" /> Saving…</span> : null}
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-xs text-mist">
            Fallback Policy
            <select
              value={fallbackPolicy}
              onChange={(e) => void updatePreferences({ fallbackPolicy: e.target.value as FallbackPolicy })}
              className="mt-1 h-9 w-full rounded-lg border border-line bg-panel px-2.5 text-xs text-ink"
            >
              <option value="auto">Auto (Cloud + Local Ollama Fallback)</option>
              <option value="hybrid">Hybrid (Cloud & Local Failover)</option>
              <option value="local_only">Local Only (Enforce Ollama)</option>
              <option value="cloud_only">Cloud Only (Disable Ollama Fallback)</option>
            </select>
          </label>
          <label className="block text-xs text-mist">
            Default Model
            <select
              value={prefs.ollamaDefaultModel}
              onChange={(e) => void updatePreferences({ ollamaDefaultModel: e.target.value })}
              className="mt-1 h-9 w-full rounded-lg border border-line bg-panel px-2.5 text-xs text-ink"
            >
              <option value="">Use Primary Model Gateway</option>
              {allAvailableOptions.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-xs text-mist">
            Fallback Model (Stagnation Escalation)
            <select
              value={prefs.ollamaFallbackModel}
              onChange={(e) => void updatePreferences({ ollamaFallbackModel: e.target.value })}
              className="mt-1 h-9 w-full rounded-lg border border-line bg-panel px-2.5 text-xs text-ink"
            >
              <option value="">Auto-select stronger model</option>
              {allAvailableOptions.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-xs text-mist">
            Context Length `num_ctx` ({prefs.ollamaNumCtx})
            <input
              type="range"
              min={2048}
              max={65536}
              step={1024}
              value={Math.min(65536, prefs.ollamaNumCtx)}
              onChange={(e) => void updatePreferences({ ollamaNumCtx: Number(e.target.value) })}
              className="mt-2.5 w-full accent-[var(--color-accent)]"
            />
          </label>
          <label className="block text-xs text-mist">
            Temperature ({prefs.ollamaTemperature.toFixed(2)})
            <input
              type="range"
              min={0}
              max={1.5}
              step={0.05}
              value={prefs.ollamaTemperature}
              onChange={(e) => void updatePreferences({ ollamaTemperature: Number(e.target.value) })}
              className="mt-2.5 w-full accent-[var(--color-accent)]"
            />
          </label>
          <label className="block text-xs text-mist">
            Max Output `num_predict`
            <input
              type="number"
              min={128}
              max={32768}
              step={128}
              value={prefs.ollamaNumPredict}
              onChange={(e) =>
                void updatePreferences({
                  ollamaNumPredict: Math.min(32768, Math.max(128, Number(e.target.value) || 2048)),
                })
              }
              className="mt-1 h-9 w-full rounded-lg border border-line bg-panel px-2.5 text-xs text-ink"
            />
          </label>
          <label className="block text-xs text-mist">
            Keep Alive & Request Timeout (sec)
            <div className="mt-1 grid grid-cols-2 gap-2">
              <input
                value={prefs.ollamaKeepAlive}
                onChange={(e) => void updatePreferences({ ollamaKeepAlive: e.target.value || "5m" })}
                placeholder="5m"
                className="h-9 rounded-lg border border-line bg-panel px-2.5 font-mono text-xs text-ink"
              />
              <input
                type="number"
                min={5}
                max={300}
                value={Math.round(prefs.ollamaTimeoutMs / 1000)}
                onChange={(e) =>
                  void updatePreferences({
                    ollamaTimeoutMs: Math.min(300_000, Math.max(5000, (Number(e.target.value) || 60) * 1000)),
                  })
                }
                className="h-9 rounded-lg border border-line bg-panel px-2.5 text-xs text-ink"
              />
            </div>
          </label>
          <label className="block text-xs text-mist">
            Embedding Model (RAG / `/api/embed`)
            <input
              value={prefs.ollamaEmbeddingModel}
              onChange={(e) => void updatePreferences({ ollamaEmbeddingModel: e.target.value || "nomic-embed-text" })}
              className="mt-1 h-9 w-full rounded-lg border border-line bg-panel px-2.5 font-mono text-xs text-ink"
            />
          </label>
          <label className="block text-xs text-mist sm:col-span-2">
            Max Parallel Agents ({prefs.maxConcurrentAgents})
            <input
              type="range"
              min={1}
              max={6}
              value={prefs.maxConcurrentAgents}
              onChange={(e) => void updatePreferences({ maxConcurrentAgents: Number(e.target.value) })}
              className="mt-2.5 w-full accent-[var(--color-accent)]"
            />
          </label>
        </div>
      </div>

      {/* Per-Agent Overrides Table (All 15 Specialized Agents) */}
      <div className="space-y-2 rounded-2xl border border-line bg-void p-4">
        <div className="text-xs font-medium text-ink">
          Per-Agent Model Overrides (All {SPECIALIZED_AGENTS.length} Agents)
        </div>
        <div className="grid gap-2 sm:grid-cols-2">
          {SPECIALIZED_AGENTS.map((agent) => (
            <label key={agent.id} className="block rounded-lg border border-line bg-panel px-2.5 py-2 text-[11px] text-mist">
              <div className="flex items-center justify-between font-medium text-ink">
                <span>{agent.name}</span>
                <span className="font-mono text-[10px] text-dim">@{agent.id}</span>
              </div>
              <select
                value={prefs.roleModels[agent.id as keyof typeof prefs.roleModels] ?? ""}
                onChange={(e) =>
                  void updatePreferences({
                    roleModels: {
                      ...prefs.roleModels,
                      [agent.id]: e.target.value || "",
                    },
                  })
                }
                className="mt-1 h-8 w-full rounded border border-line bg-void px-2 text-xs text-ink"
              >
                <option value="">Use Default / Router</option>
                {allAvailableOptions.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </div>
      </div>
    </div>
  );
}
