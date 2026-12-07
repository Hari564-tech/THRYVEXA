import { useEffect, useState, type ReactNode } from "react";
import {
  Activity,
  Bot,
  CheckCircle2,
  Download,
  Eye,
  EyeOff,
  FolderGit2,
  KeyRound,
  Monitor,
  Moon,
  RefreshCw,
  RotateCcw,
  Shield,
  Sparkles,
  Sun,
  Trash2,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useIdeStore } from "@/lib/ide-store";
import { MODELS } from "@/lib/models";
import { usePreferencesStore } from "@/lib/preferences-store";
import { useTYC } from "@/lib/store";
import { cn, formatCompact } from "@/lib/utils";
import { SPECIALIZED_AGENTS } from "@/modules/agents/catalog";
import type { RoutingMode } from "@/modules/model-gateway/types";
import type {
  AccentColor,
  IdeChatMode,
  LayoutAndUiPreferences,
  ThemePreference,
  UiDensity,
} from "@/modules/settings/user-settings.server";
import type { SystemInfrastructureStatus } from "@/modules/system/status.server";

function SectionIntro({ title, body }: { title: string; body: string }) {
  return (
    <div>
      <h3 className="text-sm font-semibold text-ink">{title}</h3>
      <p className="mt-1 max-w-2xl text-xs leading-relaxed text-mist">{body}</p>
    </div>
  );
}

function Card({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn("rounded-2xl border border-line bg-void p-4", className)}>{children}</div>
  );
}

function ToggleRow({
  label,
  description,
  checked,
  onChange,
}: {
  label: string;
  description: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <label className="flex cursor-pointer items-center justify-between gap-4 rounded-xl border border-line bg-void px-3.5 py-2.5 transition-colors hover:border-accent/40">
      <div className="min-w-0">
        <div className="text-xs font-medium text-ink">{label}</div>
        <div className="mt-0.5 text-[11px] text-dim">{description}</div>
      </div>
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="size-4 accent-[var(--color-accent)]"
      />
    </label>
  );
}

export function GeneralPreferencesBlock() {
  const prefs = usePreferencesStore((s) => s.preferences);
  const updatePreferences = usePreferencesStore((s) => s.updatePreferences);
  const saving = usePreferencesStore((s) => s.saving);

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-ink">Editor & Workspace Behavior</span>
        {saving ? <span className="text-[11px] text-accent">Syncing…</span> : null}
      </div>
      <div className="grid gap-2.5 sm:grid-cols-2">
        <label className="block text-xs text-mist">
          Interface Language
          <select
            value={prefs.language}
            onChange={(e) => void updatePreferences({ language: e.target.value })}
            className="mt-1 h-10 w-full rounded-lg border border-line bg-panel px-3 text-sm text-ink outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
          >
            <option value="en">English (US)</option>
            <option value="en-GB">English (UK)</option>
          </select>
        </label>
        <label className="block text-xs text-mist">
          Default Chat Mode
          <select
            value={prefs.chatDefaultMode}
            onChange={(e) =>
              void updatePreferences({ chatDefaultMode: e.target.value as IdeChatMode })
            }
            className="mt-1 h-10 w-full rounded-lg border border-line bg-panel px-3 text-sm text-ink outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
          >
            <option value="agent">Agent (Autonomous)</option>
            <option value="build">Build (Implement)</option>
            <option value="plan">Plan (Architecture)</option>
            <option value="ask">Ask (Read-only)</option>
            <option value="debug">Debug (Root cause)</option>
            <option value="review">Review (Audit)</option>
          </select>
        </label>
      </div>
      <ToggleRow
        label="Autosave modified buffers"
        description="Automatically persist clean Monaco edits to disk after typing pauses."
        checked={prefs.autosave}
        onChange={(autosave) => void updatePreferences({ autosave })}
      />
      <ToggleRow
        label="Confirm destructive actions"
        description="Require explicit approval before deleting files, clearing history, or running risky shell commands."
        checked={prefs.confirmDestructiveActions}
        onChange={(confirmDestructiveActions) =>
          void updatePreferences({ confirmDestructiveActions })
        }
      />
    </div>
  );
}

export function AppearanceSection() {
  const prefs = usePreferencesStore((s) => s.preferences);
  const updatePreferences = usePreferencesStore((s) => s.updatePreferences);

  const themes: { id: ThemePreference; label: string; icon: typeof Moon }[] = [
    { id: "dark", label: "THRYVEXA Dark", icon: Moon },
    { id: "light", label: "THRYVEXA Light", icon: Sun },
    { id: "system", label: "System", icon: Monitor },
  ];

  const accents: { id: AccentColor; label: string; swatch: string }[] = [
    { id: "lime", label: "THRYVEXA Lime", swatch: "#B7FF00" },
    { id: "blue", label: "Cobalt Info", swatch: "#64B5FF" },
    { id: "violet", label: "Violet", swatch: "#8b5cf6" },
    { id: "emerald", label: "Success Mint", swatch: "#35D07F" },
    { id: "amber", label: "Warning Gold", swatch: "#FFBF47" },
  ];

  const densities: { id: UiDensity; label: string }[] = [
    { id: "comfortable", label: "THRYVEXA Standard" },
    { id: "compact", label: "THRYVEXA Dark Compact" },
  ];

  return (
    <div className="space-y-5">
      <SectionIntro
        title="Appearance & Editor Typography"
        body="Customize THRYVEXA theme, electric-lime accent contrast, compact spacing density, reduced motion, and JetBrains Mono / Monaco settings."
      />

      <Card className="space-y-3">
        <div className="text-xs font-medium text-ink">Color Theme</div>
        <div className="grid grid-cols-3 gap-2">
          {themes.map((item) => {
            const Icon = item.icon;
            const active = prefs.theme === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => void updatePreferences({ theme: item.id })}
                className={cn(
                  "flex items-center justify-center gap-2 rounded-xl border px-3 py-2.5 text-xs font-medium transition-colors",
                  active
                    ? "border-accent bg-accent/15 text-ink"
                    : "border-line bg-panel text-mist hover:text-ink",
                )}
              >
                <Icon className="size-3.5" />
                {item.label}
              </button>
            );
          })}
        </div>
      </Card>

      <Card className="space-y-3">
        <div className="text-xs font-medium text-ink">Accent Palette</div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
          {accents.map((item) => {
            const active = prefs.accent === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => void updatePreferences({ accent: item.id })}
                className={cn(
                  "flex items-center gap-2 rounded-xl border px-3 py-2 text-xs font-medium transition-colors",
                  active
                    ? "border-accent bg-accent/15 text-ink"
                    : "border-line bg-panel text-mist hover:text-ink",
                )}
              >
                <span
                  className="size-3 rounded-full shrink-0"
                  style={{ backgroundColor: item.swatch }}
                />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </div>
      </Card>

      <Card className="space-y-3">
        <div className="text-xs font-medium text-ink">Editor & Layout</div>
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="block text-xs text-mist">
            UI Density
            <select
              value={prefs.density}
              onChange={(e) => void updatePreferences({ density: e.target.value as UiDensity })}
              className="mt-1 h-10 w-full rounded-lg border border-line bg-panel px-3 text-xs text-ink"
            >
              {densities.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.label}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-xs text-mist">
            Editor Font Size ({prefs.editorFontSize}px)
            <input
              type="range"
              min={11}
              max={20}
              value={prefs.editorFontSize}
              onChange={(e) => void updatePreferences({ editorFontSize: Number(e.target.value) })}
              className="mt-3 w-full accent-[var(--color-accent)]"
            />
          </label>
          <label className="block text-xs text-mist">
            Editor Font Family
            <select
              value={prefs.editorFontFamily}
              onChange={(e) =>
                void updatePreferences({
                  editorFontFamily: e.target.value as LayoutAndUiPreferences["editorFontFamily"],
                })
              }
              className="mt-1 h-10 w-full rounded-lg border border-line bg-panel px-3 text-xs text-ink"
            >
              <option value="IBM Plex Mono">IBM Plex Mono</option>
              <option value="JetBrains Mono">JetBrains Mono</option>
              <option value="Fira Code">Fira Code</option>
              <option value="monospace">System Monospace</option>
            </select>
          </label>
        </div>
        <ToggleRow
          label="Monaco word wrap"
          description="Wrap long lines inside the code editor viewport."
          checked={prefs.editorWordWrap}
          onChange={(editorWordWrap) => void updatePreferences({ editorWordWrap })}
        />
        <ToggleRow
          label="Reduce motion"
          description="Disable shimmer animations and non-essential UI transitions."
          checked={prefs.reducedMotion}
          onChange={(reducedMotion) => void updatePreferences({ reducedMotion })}
        />
      </Card>
    </div>
  );
}

export function ProvidersSection() {
  const ideStatus = useIdeStore((s) => s.ideStatus);
  const loadStatus = useIdeStore((s) => s.loadStatus);
  const providers = ideStatus?.llm?.providers ?? [];

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3">
        <SectionIntro
          title="Model Providers"
          body="Inspect live provider gateway status configured on the server or unlocked via session BYOK."
        />
        <Button variant="subtle" size="sm" onClick={() => void loadStatus()}>
          <RefreshCw className="mr-1.5 size-3.5" />
          Refresh
        </Button>
      </div>

      <div className="grid gap-2.5 sm:grid-cols-2">
        {providers.length === 0 ? (
          <Card className="col-span-full text-xs text-mist">
            Loading provider status from /api/ide-status…
          </Card>
        ) : (
          providers.map((p) => (
            <Card key={p.id} className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-xs font-semibold text-ink">
                  <span>{p.label}</span>
                  {p.active ? (
                    <span className="rounded bg-accent/15 px-1.5 py-0.5 text-[10px] text-accent">
                      Active
                    </span>
                  ) : null}
                </div>
                <p className="mt-1 text-[11px] text-dim">{p.note}</p>
              </div>
              <span
                className={cn(
                  "shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium",
                  p.configured ? "bg-ok/15 text-ok" : "bg-raised text-mist",
                )}
              >
                {p.configured ? "Ready" : "Not configured"}
              </span>
            </Card>
          ))
        )}
      </div>
    </div>
  );
}

export function ModelConfigSection() {
  const prefs = usePreferencesStore((s) => s.preferences);
  const defaultRoutingMode = usePreferencesStore((s) => s.defaultRoutingMode);
  const defaultModelId = usePreferencesStore((s) => s.defaultModelId);
  const dailyTokenQuota = usePreferencesStore((s) => s.dailyTokenQuota);
  const updatePreferences = usePreferencesStore((s) => s.updatePreferences);
  const updateModelDefaults = usePreferencesStore((s) => s.updateModelDefaults);
  const setRoutingMode = useIdeStore((s) => s.setRoutingMode);
  const setModel = useTYC((s) => s.setModel);

  const roles = [
    "supervisor",
    "planner",
    "architect",
    "frontend",
    "backend",
    "debugger",
    "testing",
    "browser",
    "assistant",
  ] as const;

  return (
    <div className="space-y-4">
      <SectionIntro
        title="Model Config & Role Routing"
        body="Configure default routing strategy, fallback primary model, sampling parameters, and per-role overrides."
      />

      <Card className="grid gap-3 sm:grid-cols-2">
        <label className="block text-xs text-mist">
          Default Routing Strategy
          <select
            value={defaultRoutingMode}
            onChange={(e) => {
              const mode = e.target.value as RoutingMode;
              setRoutingMode(mode);
              void updateModelDefaults({ defaultRoutingMode: mode });
            }}
            className="mt-1 h-10 w-full rounded-lg border border-line bg-panel px-3 text-xs text-ink"
          >
            <option value="smart">Smart (Task-aware Best Fit)</option>
            <option value="expert">Expert (Deep Reasoning & Architecture)</option>
            <option value="quality">Quality (High Precision)</option>
            <option value="budget">Budget (Low/Free Tier First)</option>
            <option value="fallback">Fallback (Resilient Chain)</option>
          </select>
        </label>

        <label className="block text-xs text-mist">
          Primary Model
          <select
            value={defaultModelId}
            onChange={(e) => {
              setModel(e.target.value);
              void updateModelDefaults({ defaultModelId: e.target.value });
            }}
            className="mt-1 h-10 w-full rounded-lg border border-line bg-panel px-3 text-xs text-ink"
          >
            {MODELS.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name} ({m.vendor})
              </option>
            ))}
          </select>
        </label>

        <label className="block text-xs text-mist">
          Temperature ({prefs.temperature.toFixed(2)})
          <input
            type="range"
            min={0}
            max={1.5}
            step={0.05}
            value={prefs.temperature}
            onChange={(e) => void updatePreferences({ temperature: Number(e.target.value) })}
            className="mt-3 w-full accent-[var(--color-accent)]"
          />
        </label>

        <label className="block text-xs text-mist">
          Max Output Tokens ({prefs.outputTokenLimit})
          <input
            type="number"
            min={256}
            max={32000}
            step={128}
            value={prefs.outputTokenLimit}
            onChange={(e) =>
              void updatePreferences({ outputTokenLimit: Math.max(256, Number(e.target.value) || 2400) })
            }
            className="mt-1 h-10 w-full rounded-lg border border-line bg-panel px-3 text-xs text-ink"
          />
        </label>

        <label className="block text-xs text-mist">
          Max Auto-Retries (0–5)
          <input
            type="number"
            min={0}
            max={5}
            value={prefs.maxRetries}
            onChange={(e) =>
              void updatePreferences({ maxRetries: Math.min(5, Math.max(0, Number(e.target.value) || 0)) })
            }
            className="mt-1 h-10 w-full rounded-lg border border-line bg-panel px-3 text-xs text-ink"
          />
        </label>

        <label className="block text-xs text-mist">
          Daily Token Quota
          <input
            type="number"
            min={1000}
            step={50000}
            value={dailyTokenQuota}
            onChange={(e) =>
              void updateModelDefaults({ dailyTokenQuota: Math.max(1000, Number(e.target.value) || 500000) })
            }
            className="mt-1 h-10 w-full rounded-lg border border-line bg-panel px-3 text-xs text-ink"
          />
        </label>
      </Card>

      <Card className="space-y-2.5">
        <div className="text-xs font-medium text-ink">Role-Specific Model Overrides</div>
        <div className="grid gap-2.5 sm:grid-cols-2">
          {roles.map((role) => (
            <label key={role} className="block text-xs capitalize text-mist">
              {role}
              <select
                value={prefs.roleModels[role] ?? ""}
                onChange={(e) =>
                  void updatePreferences({
                    roleModels: {
                      ...prefs.roleModels,
                      [role]: e.target.value || "",
                    },
                  })
                }
                className="mt-1 h-9 w-full rounded-lg border border-line bg-panel px-2.5 text-xs text-ink"
              >
                <option value="">Use Primary / Router</option>
                {MODELS.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </div>
      </Card>
    </div>
  );
}

export function ByokKeysSection() {
  const [rawKey, setRawKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const byokKeyMasked = useIdeStore((s) => s.byokKeyMasked);
  const byokStatus = useIdeStore((s) => s.byokStatus);
  const byokTesting = useIdeStore((s) => s.byokTesting);
  const testAndSaveByokKey = useIdeStore((s) => s.testAndSaveByokKey);
  const clearByokKey = useIdeStore((s) => s.clearByokKey);

  const handleSave = async () => {
    const ok = await testAndSaveByokKey(rawKey);
    if (ok) {
      setRawKey("");
      toast.success("OpenRouter key verified for this browser session");
    } else {
      toast.error("OpenRouter rejected that key or network failed");
    }
  };

  return (
    <div className="space-y-4">
      <SectionIntro
        title="API Keys (BYOK — Session-Only)"
        body="Your OpenRouter API key is held exclusively in sessionStorage for this browser tab session and sent per-request via x-openrouter-key. It is never stored in Postgres or localStorage."
      />

      <Card className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-medium text-ink">
            <KeyRound className="size-4 text-accent" />
            <span>OpenRouter Bring-Your-Own-Key</span>
          </div>
          {byokKeyMasked ? (
            <span className="rounded-full bg-ok/15 px-2.5 py-0.5 font-mono text-[11px] text-ok">
              Active: {byokKeyMasked}
            </span>
          ) : (
            <span className="rounded-full bg-raised px-2.5 py-0.5 text-[11px] text-mist">
              No session key set
            </span>
          )}
        </div>

        <div className="flex flex-col gap-2 sm:flex-row">
          <div className="flex h-10 flex-1 items-center rounded-lg border border-line bg-panel pr-1">
            <input
              type={showKey ? "text" : "password"}
              value={rawKey}
              onChange={(e) => setRawKey(e.target.value)}
              placeholder="sk-or-v1-..."
              autoComplete="off"
              className="h-full min-w-0 flex-1 bg-transparent px-3 font-mono text-xs text-ink outline-none placeholder:text-dim"
            />
            <button
              type="button"
              onClick={() => setShowKey((v) => !v)}
              aria-label={showKey ? "Hide key" : "Show key"}
              className="grid size-8 place-items-center text-mist hover:text-ink"
            >
              {showKey ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
            </button>
          </div>
          <Button
            variant="primary"
            disabled={!rawKey.trim() || byokTesting}
            onClick={() => void handleSave()}
          >
            {byokTesting ? "Verifying…" : "Verify & Use"}
          </Button>
          {byokKeyMasked ? (
            <Button variant="subtle" onClick={() => void clearByokKey()}>
              Clear Key
            </Button>
          ) : null}
        </div>

        {byokStatus ? (
          <div
            className={cn(
              "rounded-lg border px-3 py-2 text-xs",
              byokStatus.ok
                ? "border-ok/30 bg-ok/10 text-ok"
                : "border-danger/30 bg-danger/10 text-danger",
            )}
          >
            {byokStatus.ok
              ? `Verified${byokStatus.label ? ` (${byokStatus.label})` : ""}${
                  byokStatus.isFreeTier ? " · Free tier" : ""
                }${
                  typeof byokStatus.limitRemainingUsd === "number"
                    ? ` · $${byokStatus.limitRemainingUsd.toFixed(2)} remaining`
                    : ""
                }`
              : byokStatus.error || "Key check failed"}
          </div>
        ) : null}
      </Card>
    </div>
  );
}

export function AgentSettingsSection() {
  const prefs = usePreferencesStore((s) => s.preferences);
  const updatePreferences = usePreferencesStore((s) => s.updatePreferences);

  return (
    <div className="space-y-4">
      <SectionIntro
        title="Autonomous Multi-Agent Settings"
        body={`Configure concurrency and timeout limits across the ${SPECIALIZED_AGENTS.length} specialized NEXUS IDE agents.`}
      />

      <Card className="grid gap-3 sm:grid-cols-2">
        <label className="block text-xs text-mist">
          Max Concurrent Subagents (1–5)
          <input
            type="number"
            min={1}
            max={5}
            value={prefs.maxConcurrentAgents}
            onChange={(e) =>
              void updatePreferences({
                maxConcurrentAgents: Math.min(5, Math.max(1, Number(e.target.value) || 3)),
              })
            }
            className="mt-1 h-10 w-full rounded-lg border border-line bg-panel px-3 text-xs text-ink"
          />
        </label>
        <label className="block text-xs text-mist">
          Agent Execution Timeout (seconds)
          <input
            type="number"
            min={15}
            max={600}
            step={15}
            value={Math.round(prefs.agentTimeoutMs / 1000)}
            onChange={(e) =>
              void updatePreferences({
                agentTimeoutMs: Math.min(600_000, Math.max(10_000, (Number(e.target.value) || 120) * 1000)),
              })
            }
            className="mt-1 h-10 w-full rounded-lg border border-line bg-panel px-3 text-xs text-ink"
          />
        </label>
      </Card>

      <Card className="space-y-2">
        <div className="flex items-center gap-2 text-xs font-medium text-ink">
          <Bot className="size-4 text-accent" />
          <span>Active Agent Roster ({SPECIALIZED_AGENTS.length})</span>
        </div>
        <div className="grid gap-1.5 sm:grid-cols-2">
          {SPECIALIZED_AGENTS.map((agent) => (
            <div
              key={agent.id}
              className="flex items-center justify-between rounded-lg border border-line bg-panel px-2.5 py-1.5 text-[11px]"
            >
              <span className="font-medium text-ink">{agent.name}</span>
              <span className="truncate pl-2 text-dim">{agent.role}</span>
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}

export function WorkspaceSettingsSection() {
  const prefs = usePreferencesStore((s) => s.preferences);
  const updatePreferences = usePreferencesStore((s) => s.updatePreferences);
  const ideStatus = useIdeStore((s) => s.ideStatus);
  const [globsText, setGlobsText] = useState(prefs.excludedGlobs.join(", "));

  return (
    <div className="space-y-4">
      <SectionIntro
        title="Workspace & Repository Paths"
        body="Set default working directory scope, ignored directories for Explorer/Search, and inspect live Git status."
      />

      <Card className="space-y-3">
        <label className="block text-xs text-mist">
          Default Relative Workspace Path
          <input
            type="text"
            value={prefs.defaultWorkspacePath}
            onChange={(e) => void updatePreferences({ defaultWorkspacePath: e.target.value || "." })}
            className="mt-1 h-10 w-full rounded-lg border border-line bg-panel px-3 font-mono text-xs text-ink"
          />
        </label>

        <label className="block text-xs text-mist">
          Excluded Directories / Globs (comma-separated)
          <input
            type="text"
            value={globsText}
            onChange={(e) => setGlobsText(e.target.value)}
            onBlur={() => {
              const list = globsText
                .split(",")
                .map((x) => x.trim())
                .filter(Boolean);
              void updatePreferences({ excludedGlobs: list });
            }}
            className="mt-1 h-10 w-full rounded-lg border border-line bg-panel px-3 font-mono text-xs text-ink"
          />
        </label>

        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-panel px-3 py-2 text-xs text-mist">
          <FolderGit2 className="size-4 text-accent" />
          <span>Root: {ideStatus?.workspaceName || "workspace"}</span>
          <span>· Branch: {ideStatus?.branch || "main"}</span>
          <span>· Modified: {ideStatus?.dirtyCount ?? 0}</span>
        </div>
      </Card>
    </div>
  );
}

export function ExecutionSecuritySection() {
  const prefs = usePreferencesStore((s) => s.preferences);
  const updatePreferences = usePreferencesStore((s) => s.updatePreferences);

  return (
    <div className="space-y-4">
      <SectionIntro
        title="Execution & Command Security Policy"
        body="THRYVEXA enforces three-tier execution sandboxing on all terminal and agent shell invocations."
      />

      <Card className="space-y-2.5">
        <div className="flex items-start gap-2.5 text-xs">
          <Shield className="mt-0.5 size-4 shrink-0 text-ok" />
          <div>
            <div className="font-medium text-ink">Read-Only Tier (Auto-Allowed)</div>
            <p className="text-[11px] text-dim">
              git status, git diff, typecheck, lint, unit tests, and read-only diagnostics.
            </p>
          </div>
        </div>
        <div className="flex items-start gap-2.5 text-xs">
          <Shield className="mt-0.5 size-4 shrink-0 text-amber" />
          <div>
            <div className="font-medium text-ink">Approval-Required Tier (409 Prompt)</div>
            <p className="text-[11px] text-dim">
              Package installs, file writes outside read scope, or git mutations require explicit click confirmation.
            </p>
          </div>
        </div>
        <div className="flex items-start gap-2.5 text-xs">
          <Shield className="mt-0.5 size-4 shrink-0 text-danger" />
          <div>
            <div className="font-medium text-ink">Blocked Tier (HTTP 403)</div>
            <p className="text-[11px] text-dim">
              Destructive recursive deletes, privilege escalation, and arbitrary remote pipe execution are denied.
            </p>
          </div>
        </div>
      </Card>

      <ToggleRow
        label="Always confirm file deletion & history purge"
        description="Display a confirmation prompt before removing repository files or database history."
        checked={prefs.confirmDestructiveActions}
        onChange={(confirmDestructiveActions) =>
          void updatePreferences({ confirmDestructiveActions })
        }
      />
    </div>
  );
}

export function InfrastructureSection() {
  const [status, setStatus] = useState<SystemInfrastructureStatus | null>(null);
  const [loading, setLoading] = useState(true);

  const load = async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/system/status");
      if (res.ok) {
        const data = (await res.json()) as SystemInfrastructureStatus;
        setStatus(data);
      }
    } catch {
      /* handled by fallback */
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3">
        <SectionIntro
          title="Server & Infrastructure Status"
          body="Live backend telemetry across database, model providers, Playwright browser verification, Git/GitHub tooling, and deployment configuration."
        />
        <Button variant="subtle" size="sm" onClick={() => void load()} disabled={loading}>
          <RefreshCw className={cn("mr-1.5 size-3.5", loading && "animate-spin")} />
          Probe
        </Button>
      </div>

      {status ? (
        <>
          <div className="grid gap-2.5 sm:grid-cols-3">
            <Card>
              <div className="text-[11px] text-dim">System Health</div>
              <div className="mt-1 flex items-center gap-1.5 text-xs font-semibold text-ink">
                {status.ok ? (
                  <CheckCircle2 className="size-4 text-ok" />
                ) : (
                  <XCircle className="size-4 text-danger" />
                )}
                {status.ok ? "Operational" : "Degraded"}
              </div>
            </Card>
            <Card>
              <div className="text-[11px] text-dim">Cloud Connectivity</div>
              <div className="mt-1 text-xs font-semibold text-ink">
                {status.cloudReady ? "Cloud Ready" : "Local Mode"}
              </div>
            </Card>
            <Card>
              <div className="text-[11px] text-dim">Runtime</div>
              <div className="mt-1 font-mono text-xs text-ink">
                Node {status.environmentSummary.nodeVersion} · {status.environmentSummary.platform}
              </div>
            </Card>
          </div>

          <div className="space-y-2">
            {status.services.map((svc) => (
              <Card key={svc.id} className="flex items-start justify-between gap-3 py-3">
                <div className="min-w-0">
                  <div className="text-xs font-medium text-ink">{svc.name}</div>
                  <p className="mt-0.5 text-[11px] text-dim">{svc.detail}</p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {typeof svc.latencyMs === "number" ? (
                    <span className="font-mono text-[10px] text-mist">{svc.latencyMs}ms</span>
                  ) : null}
                  <span
                    className={cn(
                      "rounded-full px-2 py-0.5 text-[10px] font-medium capitalize",
                      svc.state === "running" && "bg-ok/15 text-ok",
                      svc.state === "degraded" && "bg-amber/15 text-amber",
                      svc.state === "error" && "bg-danger/15 text-danger",
                      (svc.state === "disconnected" || svc.state === "stopped") && "bg-raised text-mist",
                    )}
                  >
                    {svc.state}
                  </span>
                </div>
              </Card>
            ))}
          </div>
        </>
      ) : (
        <Card className="text-xs text-mist">
          {loading ? "Probing infrastructure endpoints…" : "Unable to reach /api/system/status."}
        </Card>
      )}
    </div>
  );
}

export function PrivacyDataSection({ onClose }: { onClose: () => void }) {
  const clearChats = useTYC((s) => s.clearChats);
  const [busy, setBusy] = useState(false);

  const exportData = async () => {
    setBusy(true);
    try {
      const res = await fetch("/api/settings", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "export_data" }),
      });
      const payload = await res.json();
      if (!res.ok) {
        toast.error((payload as { error?: string }).error || "Sign in required to export account data.");
        return;
      }
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `thryvexa-export-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      toast.success("Exported settings & run history");
    } catch {
      toast.error("Failed to export data");
    } finally {
      setBusy(false);
    }
  };

  const clearHistory = async () => {
    setBusy(true);
    try {
      clearChats();
      const res = await fetch("/api/settings", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "clear_history" }),
      });
      if (res.ok) {
        toast.success("Cleared workspace session & persisted IDE logs");
        onClose();
      } else {
        toast.success("Cleared local chats (sign in to purge DB telemetry too)");
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <SectionIntro
        title="Privacy, Telemetry & Data Portability"
        body="Manage user data export and cleanup. API keys are never persisted server-side and are redacted from telemetry."
      />

      <Card className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-xs font-medium text-ink">Export Settings & Workspace History</div>
          <p className="text-[11px] text-dim">
            Downloads your UI preferences, change sets, and usage summary as JSON.
          </p>
        </div>
        <Button variant="subtle" size="sm" disabled={busy} onClick={() => void exportData()}>
          <Download className="mr-1.5 size-3.5" />
          Export JSON
        </Button>
      </Card>

      <Card className="flex flex-wrap items-center justify-between gap-3 border-danger/30">
        <div>
          <div className="text-xs font-medium text-ink">Clear Conversations & Telemetry History</div>
          <p className="text-[11px] text-dim">
            Removes chat history locally and clears non-audit activity logs for your account.
          </p>
        </div>
        <Button variant="subtle" size="sm" disabled={busy} onClick={() => void clearHistory()}>
          <Trash2 className="mr-1.5 size-3.5 text-danger" />
          Clear History
        </Button>
      </Card>
    </div>
  );
}

export function AdvancedSettingsSection() {
  const tokensUsed = useTYC((s) => s.tokensUsed);
  const lastLatency = useTYC((s) => s.lastLatency);
  const prefs = usePreferencesStore((s) => s.preferences);
  const updatePreferences = usePreferencesStore((s) => s.updatePreferences);
  const setView = useTYC((s) => s.setView);
  const setSettingsOpen = useTYC((s) => s.setSettingsOpen);

  const resetDefaults = async () => {
    await updatePreferences({
      theme: "dark",
      accent: "blue",
      editorFontSize: 13,
      editorFontFamily: "IBM Plex Mono",
      editorWordWrap: true,
      density: "comfortable",
      reducedMotion: false,
      autosave: false,
      confirmDestructiveActions: true,
      chatDefaultMode: "agent",
      temperature: 0.3,
      outputTokenLimit: 2400,
      maxRetries: 2,
      maxConcurrentAgents: 3,
      agentTimeoutMs: 120000,
    });
    toast.success("Restored default IDE settings");
  };

  return (
    <div className="space-y-4">
      <SectionIntro
        title="Advanced Diagnostics & Reset"
        body="Inspect session runtime metrics, jump to telemetry analytics, or restore default preferences."
      />

      <div className="grid gap-3 sm:grid-cols-2">
        <Card>
          <div className="text-[11px] text-dim">Session Token Total</div>
          <div className="mt-1 font-mono text-sm font-semibold text-ink">
            {formatCompact(tokensUsed)} tokens
          </div>
        </Card>
        <Card>
          <div className="text-[11px] text-dim">Last Response Latency</div>
          <div className="mt-1 font-mono text-sm font-semibold text-ink">
            {lastLatency.toFixed(2)}s
          </div>
        </Card>
      </div>

      <Card className="flex flex-wrap items-center justify-between gap-2">
        <Button
          variant="subtle"
          size="sm"
          onClick={() => {
            setSettingsOpen(false);
            setView("analytics");
          }}
        >
          <Activity className="mr-1.5 size-3.5" />
          Open Telemetry Analytics
        </Button>
        <Button variant="subtle" size="sm" onClick={() => void resetDefaults()}>
          <RotateCcw className="mr-1.5 size-3.5" />
          Reset All Preferences
        </Button>
      </Card>

      <div className="flex items-center gap-2 text-[11px] text-dim">
        <Sparkles className="size-3.5 text-accent" />
        <span>
          Active mode: {prefs.chatDefaultMode} · Accent: {prefs.accent} · Theme: {prefs.theme}
        </span>
      </div>
    </div>
  );
}

export function IntegrationsTabsWrapper({
  appsPanel,
  mcpPanel,
  datadogPanel,
}: {
  appsPanel: ReactNode;
  mcpPanel: ReactNode;
  datadogPanel: ReactNode;
}) {
  const [sub, setSub] = useState<"apps" | "mcp" | "datadog">("apps");
  return (
    <div className="space-y-4">
      <div className="inline-flex rounded-xl border border-line bg-void p-1">
        {(
          [
            { id: "apps", label: "Connected Apps" },
            { id: "mcp", label: "MCP Servers" },
            { id: "datadog", label: "Datadog Telemetry" },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setSub(tab.id)}
            className={cn(
              "rounded-lg px-3 py-1.5 text-xs font-medium transition-colors",
              sub === tab.id ? "bg-raised text-ink" : "text-mist hover:text-ink",
            )}
          >
            {tab.label}
          </button>
        ))}
      </div>
      {sub === "apps" ? appsPanel : sub === "mcp" ? mcpPanel : datadogPanel}
    </div>
  );
}
