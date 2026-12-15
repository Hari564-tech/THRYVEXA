import { useEffect, useState } from "react";
import { Check, Cpu, Eye, EyeOff, KeyRound, Plus, RefreshCw, Server, ShieldCheck, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { useIdeStore } from "@/lib/ide-store";
import { usePreferencesStore } from "@/lib/preferences-store";
import { useTYC } from "@/lib/store";
import { cn } from "@/lib/utils";
import type { CustomProviderEndpointConfig, FallbackPolicy } from "@/modules/model-gateway/types";

type ProviderItem = {
  id: string;
  label: string;
  defaultModelId: string;
  placeholder: string;
  keyHint: string;
  requiresBaseUrl?: boolean;
  localRuntime?: boolean;
  configured: boolean;
  status: string;
  maskedKey: string;
  baseUrl: string;
  customModel: string;
  note: string;
};

type VaultInfo = {
  mode: "os-keychain" | "env-secret" | "local-keyfile" | "ephemeral";
  algorithm: "aes-256-gcm";
};

const FALLBACK_POLICY_OPTIONS: ReadonlyArray<{
  value: FallbackPolicy;
  label: string;
  description: string;
}> = [
  {
    value: "auto",
    label: "Auto (Cloud + Local Fallback)",
    description: "Uses cloud providers first and automatically falls back to healthy local Ollama on failure.",
  },
  {
    value: "hybrid",
    label: "Hybrid (Resilient Multi-Tier)",
    description: "Routes per-role across cloud & Ollama with automatic failover in either direction.",
  },
  {
    value: "local_only",
    label: "Local Only (Ollama Offline)",
    description: "Strictly enforces local Ollama inference and blocks all external cloud model calls.",
  },
  {
    value: "cloud_only",
    label: "Cloud Only (No Local Fallback)",
    description: "Uses cloud providers exclusively and disables automatic Ollama fallback.",
  },
];

export function ModelProvidersVaultPanel() {
  const ideStatus = useIdeStore((s) => s.ideStatus);
  const loadStatus = useIdeStore((s) => s.loadStatus);
  const activeModel = useTYC((s) => s.model);
  const setModel = useTYC((s) => s.setModel);
  const openSettingsSection = useTYC((s) => s.openSettingsSection);
  const prefs = usePreferencesStore((s) => s.preferences);
  const updatePreferences = usePreferencesStore((s) => s.updatePreferences);

  const [providers, setProviders] = useState<ProviderItem[]>([]);
  const [customEndpoints, setCustomEndpoints] = useState<CustomProviderEndpointConfig[]>([]);
  const [vaultInfo, setVaultInfo] = useState<VaultInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string>("openrouter");
  const [selectedCustomId, setSelectedCustomId] = useState<string>("custom");
  const [customLabelInput, setCustomLabelInput] = useState("");
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [baseUrlInput, setBaseUrlInput] = useState("");
  const [customModelInput, setCustomModelInput] = useState("");
  const [showSecret, setShowSecret] = useState(false);
  const [busy, setBusy] = useState(false);

  const fallbackPolicy: FallbackPolicy = prefs.fallbackPolicy ?? "auto";

  const fetchProviders = async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/providers");
      if (!res.ok) return;
      const data = (await res.json()) as {
        ok?: boolean;
        providers?: ProviderItem[];
        customEndpoints?: CustomProviderEndpointConfig[];
        vaultInfo?: VaultInfo;
      };
      if (data.ok && Array.isArray(data.providers)) {
        setProviders(data.providers);
      }
      if (Array.isArray(data.customEndpoints)) {
        setCustomEndpoints(data.customEndpoints);
      }
      if (data.vaultInfo) {
        setVaultInfo(data.vaultInfo);
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void fetchProviders();
  }, [ideStatus?.llm?.provider]);

  const activeProvider = providers.find((p) => p.id === selectedId) ?? providers[0] ?? null;

  const activeBaseUrl = activeProvider?.baseUrl || "";
  const activeCustomModel = activeProvider?.customModel || "";

  useEffect(() => {
    if (selectedId === "custom") {
      const matched = customEndpoints.find((ep) => ep.id === selectedCustomId);
      if (matched) {
        setCustomLabelInput(matched.label);
        setBaseUrlInput(matched.baseUrl);
        setCustomModelInput(matched.defaultModel);
        setApiKeyInput("");
        return;
      }
    }
    setCustomLabelInput("");
    setBaseUrlInput(activeBaseUrl);
    setCustomModelInput(activeCustomModel);
    setApiKeyInput("");
  }, [selectedId, selectedCustomId, activeBaseUrl, activeCustomModel, customEndpoints]);

  const handleSaveProvider = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeProvider) return;
    setBusy(true);
    try {
      const isCustom = activeProvider.id === "custom";
      const res = await fetch("/api/providers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "save",
          providerId: activeProvider.id,
          ...(isCustom
            ? {
                customId: selectedCustomId === "__new__" ? undefined : selectedCustomId,
                label: customLabelInput.trim() || undefined,
              }
            : {}),
          apiKey: apiKeyInput.trim(),
          baseUrl: baseUrlInput.trim(),
          customModel: customModelInput.trim(),
          verify: true,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        customId?: string;
        detail?: string;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        toast.error(data.error || "Could not verify provider credentials.");
        return;
      }
      toast.success(data.detail || `Connected ${activeProvider.label}`);
      setApiKeyInput("");
      if (isCustom && data.customId) {
        setSelectedCustomId(data.customId);
      }
      const chosenModel =
        isCustom && customModelInput.trim()
          ? data.customId && data.customId !== "custom"
            ? `custom:${data.customId}:${customModelInput.trim()}`
            : `custom:${customModelInput.trim()}`
          : activeProvider.defaultModelId;
      setModel(chosenModel);
      await Promise.all([fetchProviders(), loadStatus()]);
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveProvider = async (providerId: string, customId?: string) => {
    setBusy(true);
    try {
      const res = await fetch("/api/providers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "delete", providerId, customId }),
      });
      if (res.ok) {
        toast.success(`Cleared saved credentials for ${customId && customId !== "custom" ? customId : providerId}`);
        if (customId && customId === selectedCustomId) {
          setSelectedCustomId("custom");
        }
        await Promise.all([fetchProviders(), loadStatus()]);
      }
    } finally {
      setBusy(false);
    }
  };

  const activateProviderModel = (p: ProviderItem) => {
    const modelSlug =
      p.id === "custom" && p.customModel
        ? `custom:${p.customModel}`
        : p.id === "ollama" && p.customModel
          ? `ollama/${p.customModel}`
          : p.defaultModelId;
    setModel(modelSlug);
    toast.success(`Active model switched to ${p.label} (${modelSlug})`);
  };

  const activateCustomEndpoint = (ep: CustomProviderEndpointConfig) => {
    const modelSlug =
      ep.id === "custom"
        ? `custom:${ep.defaultModel || "custom-model"}`
        : `custom:${ep.id}:${ep.defaultModel || "custom-model"}`;
    setModel(modelSlug);
    toast.success(`Active model switched to ${ep.label} (${ep.defaultModel})`);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-ink">All Model Providers ({providers.length || 14} Supported)</h3>
          <p className="mt-1 text-xs text-mist">
            Select any AI provider below to verify & save encrypted credentials and route chat/agents directly through
            that provider.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-ok/30 bg-ok/10 px-2.5 font-mono text-[11px] text-ok">
            <ShieldCheck className="size-3.5" />
            Vault: AES-256-GCM ({vaultInfo?.mode ?? "encrypted"})
          </span>
          <button
            type="button"
            onClick={() => void Promise.all([fetchProviders(), loadStatus()])}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-panel px-3 text-xs text-mist hover:bg-raised hover:text-ink"
          >
            <RefreshCw className={cn("size-3.5", loading && "animate-spin")} />
            Refresh
          </button>
        </div>
      </div>

      {/* Fallback Policy Selector */}
      <div className="rounded-2xl border border-line bg-void p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-xs font-semibold text-ink">Execution Fallback Policy</div>
            <p className="mt-0.5 text-[11px] text-mist">
              {FALLBACK_POLICY_OPTIONS.find((o) => o.value === fallbackPolicy)?.description}
            </p>
          </div>
          <select
            aria-label="Fallback Policy"
            value={fallbackPolicy}
            onChange={(e) => {
              const next = e.target.value as FallbackPolicy;
              void updatePreferences({ fallbackPolicy: next });
              toast.success(`Fallback policy set to ${next}`);
            }}
            className="h-9 rounded-lg border border-line bg-panel px-3 text-xs font-medium text-ink outline-none focus:border-accent"
          >
            {FALLBACK_POLICY_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {providers.map((p) => {
          const isSelected = selectedId === p.id;
          const isModelUsingThis =
            activeModel === p.defaultModelId ||
            (p.id === "ollama" && (activeModel.startsWith("ollama/") || activeModel.startsWith("ollama:"))) ||
            (p.id === "custom" && (activeModel === "custom-model" || activeModel.startsWith("custom:")));
          return (
            <button
              key={p.id}
              type="button"
              onClick={() => setSelectedId(p.id)}
              className={cn(
                "flex flex-col justify-between rounded-xl border p-3 text-left transition-colors",
                isSelected
                  ? "border-accent bg-raised"
                  : p.configured
                    ? "border-ok/35 bg-panel hover:bg-raised"
                    : "border-line bg-void hover:bg-raised",
              )}
            >
              <div className="flex w-full items-start justify-between gap-2">
                <span className="text-xs font-semibold text-ink">{p.label}</span>
                <span
                  className={cn(
                    "shrink-0 rounded-full px-2 py-0.5 font-mono text-[10px]",
                    p.status === "connected" || p.configured
                      ? "bg-ok/15 text-ok"
                      : "bg-panel text-dim",
                  )}
                >
                  {p.status === "connected" ? "Connected" : p.configured ? "Configured" : "Not set"}
                </span>
              </div>
              <p className="mt-1 line-clamp-2 text-[11px] text-mist">{p.keyHint}</p>
              <div className="mt-2 flex items-center justify-between gap-2 text-[10px] text-dim">
                <span className="truncate font-mono">{p.maskedKey || p.defaultModelId}</span>
                {isModelUsingThis ? (
                  <span className="inline-flex items-center gap-1 text-accent">
                    <Check className="size-3" /> Selected
                  </span>
                ) : null}
              </div>
            </button>
          );
        })}
      </div>

      {activeProvider ? (
        <form onSubmit={(e) => void handleSaveProvider(e)} className="space-y-3 rounded-2xl border border-line bg-panel p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              {activeProvider.localRuntime ? (
                <Server className="size-4 text-accent" />
              ) : (
                <Cpu className="size-4 text-accent" />
              )}
              <span className="text-xs font-semibold text-ink">Configure {activeProvider.label}</span>
            </div>
            <div className="flex items-center gap-2">
              {activeProvider.configured ? (
                <button
                  type="button"
                  onClick={() => activateProviderModel(activeProvider)}
                  className="inline-flex h-7 items-center gap-1 rounded-md border border-accent/40 bg-accent/15 px-2.5 text-[11px] font-medium text-ink hover:bg-accent/25"
                >
                  <Check className="size-3 text-accent" />
                  Use {activeProvider.label} Now
                </button>
              ) : null}
              {activeProvider.maskedKey && activeProvider.maskedKey !== "env-configured" ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void handleRemoveProvider(
                      activeProvider.id,
                      activeProvider.id === "custom" ? selectedCustomId : undefined,
                    )
                  }
                  className="inline-flex h-7 items-center gap-1 rounded-md border border-line px-2 text-[11px] text-mist hover:border-danger/40 hover:text-danger"
                >
                  <Trash2 className="size-3" />
                  Clear Key
                </button>
              ) : null}
            </div>
          </div>

          <p className="text-[11px] text-mist">{activeProvider.note}</p>

          {activeProvider.localRuntime ? (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => openSettingsSection("ollama")}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-accent px-3 text-xs font-semibold text-accent-fg"
              >
                <Server className="size-3.5" />
                Open Models & Ollama Setup
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              {activeProvider.requiresBaseUrl ? (
                <>
                  {/* Saved Multiple Custom OpenAI-Compatible Endpoints */}
                  <div className="space-y-2 rounded-xl border border-line bg-void p-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold text-ink">
                        Saved Custom OpenAI-Compatible Endpoints ({customEndpoints.length})
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedCustomId("__new__");
                          setCustomLabelInput("");
                          setBaseUrlInput("");
                          setCustomModelInput("");
                          setApiKeyInput("");
                        }}
                        className="inline-flex h-7 items-center gap-1 rounded-md border border-line bg-panel px-2 text-[11px] text-ink hover:bg-raised"
                      >
                        <Plus className="size-3" />
                        Add Endpoint
                      </button>
                    </div>
                    {customEndpoints.length > 0 ? (
                      <div className="grid gap-1.5 sm:grid-cols-2">
                        {customEndpoints.map((ep) => {
                          const isEpSelected = selectedCustomId === ep.id;
                          return (
                            <div
                              key={ep.id}
                              className={cn(
                                "flex items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-[11px]",
                                isEpSelected ? "border-accent bg-panel" : "border-line bg-panel/60",
                              )}
                            >
                              <button
                                type="button"
                                onClick={() => setSelectedCustomId(ep.id)}
                                className="min-w-0 flex-1 text-left"
                              >
                                <div className="truncate font-semibold text-ink">{ep.label}</div>
                                <div className="truncate font-mono text-[10px] text-dim">
                                  {ep.baseUrl} · {ep.defaultModel}
                                </div>
                              </button>
                              <div className="flex shrink-0 items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => activateCustomEndpoint(ep)}
                                  className="rounded border border-accent/40 bg-accent/15 px-1.5 py-0.5 text-[10px] text-ink hover:bg-accent/25"
                                >
                                  Use
                                </button>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => void handleRemoveProvider("custom", ep.id)}
                                  aria-label={`Delete ${ep.label}`}
                                  className="rounded border border-line p-1 text-mist hover:border-danger/40 hover:text-danger"
                                >
                                  <Trash2 className="size-3" />
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <p className="text-[11px] text-dim">
                        No custom endpoints saved yet. Add LM Studio, vLLM, LiteLLM, or Azure OpenAI-compatible URLs
                        below.
                      </p>
                    )}
                  </div>

                  <div className="grid gap-2.5 sm:grid-cols-3">
                    <label className="block text-[11px] text-mist">
                      Endpoint Label
                      <input
                        value={customLabelInput}
                        onChange={(e) => setCustomLabelInput(e.target.value)}
                        placeholder="e.g. LM Studio Local"
                        className="mt-1 h-9 w-full rounded-lg border border-line bg-void px-3 text-xs text-ink outline-none focus:border-accent"
                      />
                    </label>
                    <label className="block text-[11px] text-mist">
                      OpenAI-Compatible Base URL
                      <input
                        required
                        value={baseUrlInput}
                        onChange={(e) => setBaseUrlInput(e.target.value)}
                        placeholder="http://127.0.0.1:1234/v1"
                        className="mt-1 h-9 w-full rounded-lg border border-line bg-void px-3 font-mono text-xs text-ink outline-none focus:border-accent"
                      />
                    </label>
                    <label className="block text-[11px] text-mist">
                      Model Slug / ID
                      <input
                        value={customModelInput}
                        onChange={(e) => setCustomModelInput(e.target.value)}
                        placeholder="e.g. qwen2.5-coder-32b"
                        className="mt-1 h-9 w-full rounded-lg border border-line bg-void px-3 font-mono text-xs text-ink outline-none focus:border-accent"
                      />
                    </label>
                  </div>
                </>
              ) : null}

              <div className="flex flex-col gap-2 sm:flex-row">
                <div className="flex h-9 flex-1 items-center rounded-lg border border-line bg-void pr-1">
                  <KeyRound className="ml-2.5 size-3.5 shrink-0 text-dim" />
                  <input
                    type={showSecret ? "text" : "password"}
                    value={apiKeyInput}
                    onChange={(e) => setApiKeyInput(e.target.value)}
                    placeholder={activeProvider.placeholder}
                    autoComplete="off"
                    className="h-full min-w-0 flex-1 bg-transparent px-2.5 font-mono text-xs text-ink outline-none placeholder:text-dim"
                  />
                  <button
                    type="button"
                    onClick={() => setShowSecret((v) => !v)}
                    className="grid size-7 place-items-center text-mist hover:text-ink"
                    aria-label={showSecret ? "Hide key" : "Show key"}
                  >
                    {showSecret ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
                  </button>
                </div>
                <button
                  type="submit"
                  disabled={busy || (!apiKeyInput.trim() && !activeProvider.requiresBaseUrl)}
                  className="inline-flex h-9 shrink-0 items-center justify-center rounded-lg bg-accent px-4 text-xs font-semibold text-accent-fg disabled:opacity-40"
                >
                  {busy ? "Verifying..." : "Verify & Connect"}
                </button>
              </div>
            </div>
          )}
        </form>
      ) : null}
    </div>
  );
}
