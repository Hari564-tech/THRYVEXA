import { useEffect, useId, useState } from "react";
import {
  Bot,
  Cpu,
  FolderGit2,
  KeyRound,
  Lock,
  MessagesSquare,
  Monitor,
  Palette,
  Rocket,
  Server,
  Shield,
  Sliders,
  SlidersHorizontal,
  Wrench,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  AdvancedSettingsSection,
  AgentSettingsSection,
  AppearanceSection,
  ByokKeysSection,
  ExecutionSecuritySection,
  GeneralPreferencesBlock,
  InfrastructureSection,
  IntegrationsTabsWrapper,
  ModelConfigSection,
  PrivacyDataSection,
  ProvidersSection,
  WorkspaceSettingsSection,
} from "@/components/settings/SettingsSectionsV2";
import { OllamaSettingsPanel } from "@/components/settings/OllamaSettingsPanel";
import { DesktopSettingsPanel } from "@/components/settings/DesktopSettingsPanel";
import { ConnectorsHubPanel } from "@/components/settings/ConnectorsHubPanel";
import { findModel } from "@/lib/models";
import { useTYC } from "@/lib/store";
import { useSync } from "@/lib/workspace-sync";
import { cn, formatCompact } from "@/lib/utils";

const SECTIONS = [
  { id: "general", label: "General", icon: SlidersHorizontal },
  { id: "appearance", label: "Appearance", icon: Palette },
  { id: "providers", label: "Model Providers", icon: Cpu },
  { id: "ollama", label: "Models & Ollama", icon: Server },
  { id: "model-config", label: "Model Config", icon: Sliders },
  { id: "api-keys", label: "API Keys (BYOK)", icon: KeyRound },
  { id: "agents", label: "Agent Settings", icon: Bot },
  { id: "workspace", label: "Workspace", icon: FolderGit2 },
  { id: "security", label: "Execution & Security", icon: Shield },
  { id: "infrastructure", label: "Server & Infra", icon: Server },
  { id: "integrations", label: "Integrations", icon: MessagesSquare },
  { id: "privacy", label: "Privacy & Data", icon: Lock },
  { id: "desktop", label: "Desktop & Updates", icon: Monitor },
  { id: "about", label: "About THRYVEXA", icon: Rocket },
  { id: "advanced", label: "Advanced", icon: Wrench },
] as const;

type SectionId = (typeof SECTIONS)[number]["id"];

export function SettingsDialog() {
  const open = useTYC((s) => s.settingsOpen);
  const setOpen = useTYC((s) => s.setSettingsOpen);
  const requestedSection = useTYC((s) => s.settingsSection);
  const [section, setSection] = useState<SectionId>("general");
  const titleId = useId();

  useEffect(() => {
    if (open && requestedSection && SECTIONS.some((s) => s.id === requestedSection)) {
      setSection(requestedSection as SectionId);
    }
  }, [open, requestedSection]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, setOpen]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[60] flex items-end justify-center bg-black/70 p-0 sm:items-center sm:p-4">
      <div className="absolute inset-0" aria-hidden="true" onClick={() => setOpen(false)} />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="settings-in relative flex h-[min(100dvh,780px)] w-full max-w-5xl flex-col overflow-hidden rounded-t-3xl border border-line bg-panel shadow-none sm:rounded-3xl"
      >
        <header className="flex items-start gap-3 border-b border-line px-4 py-4 sm:px-5">
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="text-lg font-semibold tracking-tight" style={{ fontFamily: "var(--font-display)" }}>
              THRYVEXA Settings
            </h2>
            <p className="mt-0.5 text-sm text-mist">
              Configure appearance, models, BYOK keys, 15 agents, workspace policy, desktop runtime &amp; integrations · Powered by Traya Yukti Core.
            </p>
          </div>
          <Button variant="ghost" size="iconSm" aria-label="Close settings" onClick={() => setOpen(false)}>
            <X className="size-4" />
          </Button>
        </header>

        <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
          <nav className="custom-scroll flex gap-1 overflow-x-auto border-b border-line px-3 py-2 sm:w-52 sm:shrink-0 sm:flex-col sm:overflow-y-auto sm:border-r sm:border-b-0 sm:px-2.5 sm:py-3">
            {SECTIONS.map((item) => {
              const Icon = item.icon;
              const selected = section === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSection(item.id)}
                  className={cn(
                    "flex h-9 shrink-0 items-center gap-2 rounded-lg px-3 text-xs font-medium transition-colors",
                    selected
                      ? "bg-accent/15 text-ink ring-1 ring-accent/30"
                      : "text-mist hover:bg-raised hover:text-ink",
                  )}
                >
                  <Icon className="size-3.5 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
          </nav>
          <div className="custom-scroll min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6">
            {section === "general" && <GeneralSection onClose={() => setOpen(false)} />}
            {section === "appearance" && <AppearanceSection />}
            {section === "providers" && <ProvidersSection />}
            {section === "ollama" && <OllamaSettingsPanel />}
            {section === "model-config" && <ModelConfigSection />}
            {section === "api-keys" && <ByokKeysSection />}
            {section === "agents" && <AgentSettingsSection />}
            {section === "workspace" && <WorkspaceSettingsSection />}
            {section === "security" && <ExecutionSecuritySection />}
            {section === "infrastructure" && <InfrastructureSection />}
            {section === "integrations" && (
              <IntegrationsTabsWrapper
                appsPanel={<AppsSection />}
                mcpPanel={<McpSection onOpenManager={() => { setOpen(false); useTYC.getState().setView("mcp"); }} />}
                datadogPanel={<VaultNoticeSection />}
              />
            )}
            {section === "privacy" && <PrivacyDataSection onClose={() => setOpen(false)} />}
            {section === "desktop" && <DesktopSettingsPanel />}
            {section === "about" && <AboutThryvexaSection />}
            {section === "advanced" && <AdvancedSettingsSection />}
          </div>
        </div>
      </div>
    </div>
  );
}

function AboutThryvexaSection() {
  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-line bg-void p-6 text-center">
        <div className="mx-auto max-w-xs overflow-hidden rounded-xl border border-line bg-black p-3">
          <img
            src="/thryvexa-logo.jpg"
            alt="THRYVEXA — Powered by Traya Yukti Core"
            className="mx-auto block h-auto w-full rounded-md object-contain"
          />
        </div>
        <h3 className="mt-4 text-lg font-bold tracking-[0.14em] text-ink uppercase" style={{ fontFamily: "var(--font-display)" }}>
          THRYVEXA
        </h3>
        <p className="mt-1 text-xs font-medium tracking-wider text-accent uppercase">
          Autonomous AI Development Platform
        </p>
        <p className="mt-2 text-sm text-ink">Build Beyond Limits.</p>
        <p className="mt-1 text-xs text-mist">Powered by Traya Yukti Core</p>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <Stat label="Product Architecture" value="Electron + TanStack + Nitro" />
        <Stat label="Autonomous Runtime" value="15 Specialized AI Agents" />
        <Stat label="Persistence" value="PGLite / PostgreSQL + Better Auth" />
      </div>
    </div>
  );
}

function GeneralSection({ onClose }: { onClose: () => void }) {
  const model = useTYC((s) => s.model);
  const tokensUsed = useTYC((s) => s.tokensUsed);
  const lastLatency = useTYC((s) => s.lastLatency);
  const clearChats = useTYC((s) => s.clearChats);
  const sync = useSync();
  return (
    <div className="space-y-4">
      <SectionIntro
        title="Workspace"
        body="Conversations, sites, and projects sync to your authenticated THRYVEXA database. API keys, OAuth tokens, and MCP secrets are encrypted at rest with AES-256-GCM."
      />
      <div className="grid gap-3 sm:grid-cols-2">
        <Stat label="Active model" value={findModel(model).name} />
        <Stat
          label="Session usage"
          value={
            tokensUsed > 0 || lastLatency !== null
              ? `${formatCompact(tokensUsed)} tokens · ${lastLatency !== null ? `${lastLatency.toFixed(2)}s` : "Latency unavailable"}`
              : "Usage unavailable"
          }
        />
      </div>
      <CoreStatus />
      <GeneralPreferencesBlock />
      <p className="text-xs text-mist">
        Server copy: {sync.state === "live" ? "saved" : sync.state === "saving" ? "saving" : sync.state === "offline" ? "offline, this browser only" : "starting"}
        {sync.revision > 0 ? ` · revision ${sync.revision}` : ""}
      </p>
      <Button
        variant="subtle"
        className="w-full sm:w-auto"
        onClick={() => {
          clearChats();
          onClose();
        }}
      >
        Clear chats
      </Button>
    </div>
  );
}

type HealthProvider = {
  id: string;
  label: string;
  configured: boolean;
  active: boolean;
  note: string;
  signup?: string;
};

function CoreStatus() {
  const [health, setHealth] = useState<{
    ai: boolean;
    provider: string;
    model: string | null;
    database: string;
    tokens: number;
    providers: HealthProvider[];
  } | null>(null);

  useEffect(() => {
    let cancel = false;
    void fetch("/api/health")
      .then((res) => (res.ok ? res.json() : null))
      .then((body) => {
        if (!cancel && body) setHealth(body);
      })
      .catch(() => undefined);
    return () => {
      cancel = true;
    };
  }, []);

  const active = health?.providers.find((item) => item.active);
  return (
    <div className="space-y-3 rounded-xl border border-line p-3">
      <div>
        <div className="text-sm font-medium">{health?.ai ? "TYC Core is live" : "TYC Core is offline"}</div>
        <p className="mt-1 text-xs leading-5 text-mist">
          {health?.ai
            ? `${active?.label ?? "The model"} is connected${health.model ? ` (${health.model})` : ""}. You do not paste a key for chat.`
            : "No cloud model is connected in this environment."}
          {health ? ` Workspace database: ${health.database === "neon" ? "Neon" : "local"}.` : ""}
          {health && health.tokens > 0 ? ` Server usage ${formatCompact(health.tokens)} tokens.` : ""}
        </p>
      </div>
      <ul className="space-y-2">
        {(health?.providers ?? []).map((item) => (
          <li key={item.id} className="text-xs leading-5 text-mist">
            <span className="text-ink">{item.label}</span>
            <span className="mx-1.5 text-dim">·</span>
            {item.active ? "in use" : item.configured ? "ready" : "not set"}
            <span className="mt-0.5 block">{item.note}</span>
            {item.signup && !health?.ai ? (
              <a className="text-ink underline" href={item.signup} target="_blank" rel="noreferrer">
                Create a free {item.label} key
              </a>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

function AppsSection() {
  return <ConnectorsHubPanel />;
}

function McpSection({ onOpenManager }: { onOpenManager: () => void }) {
  return (
    <div className="space-y-4">
      <SectionIntro
        title="MCP Servers (Encrypted Vault)"
        body="THRYVEXA manages stdio, SSE, and Streamable HTTP MCP servers with encrypted credentials, SSRF guards, live tool/resource/prompt inspection, and HITL approval policies."
      />
      <Button variant="primary" onClick={onOpenManager}>
        <Server className="size-4" />
        Open MCP Server Manager
      </Button>
    </div>
  );
}

function VaultNoticeSection() {
  return (
    <div className="space-y-3 rounded-2xl border border-line bg-void p-4">
      <SectionIntro
        title="Encrypted Credential Storage"
        body="Browser localStorage secret storage has been removed. All plugin tokens, API keys, and webhook secrets are encrypted server-side with AES-256-GCM (backed by OS keychain safeStorage on Desktop)."
      />
    </div>
  );
}

function SectionIntro({ title, body }: { title: string; body: string }) {
  return (
    <div>
      <h3 className="text-sm font-semibold">{title}</h3>
      <p className="mt-1 max-w-xl text-sm text-mist">{body}</p>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-2xl border border-line bg-void px-3 py-3">
      <div className="text-xs text-mist">{label}</div>
      <div className="mt-1 text-sm font-medium tabular-nums">{value}</div>
    </div>
  );
}
