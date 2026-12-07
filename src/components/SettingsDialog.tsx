import { useEffect, useId, useState, type ReactNode } from "react";
import {
  Bot,
  Bug,
  Calendar,
  Check,
  CircleDot,
  Cpu,
  CreditCard,
  Eye,
  EyeOff,
  FileText,
  Folder,
  FolderGit2,
  GitBranch,
  Hash,
  KeyRound,
  Lock,
  Mail,
  MessagesSquare,
  Monitor,
  Palette,
  PenTool,
  Plus,
  RefreshCw,
  Rocket,
  Server,
  Shield,
  Sliders,
  SlidersHorizontal,
  Trash2,
  Wrench,
  X,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { toast } from "sonner";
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
import {
  APP_CATALOG,
  DATADOG_SITES,
  TYC_PROJECT,
  type AppId,
  type DatadogSite,
} from "@/lib/integrations";
import { attachDatadogProject, probeMcp } from "@/lib/integrations-client";
import { ALL_APP_IDS, useIntegrations } from "@/lib/integrations-store";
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

const APP_ICONS: Record<AppId, LucideIcon> = {
  github: GitBranch,
  slack: Hash,
  notion: FileText,
  linear: CircleDot,
  gmail: Mail,
  calendar: Calendar,
  drive: Folder,
  figma: PenTool,
  sentry: Bug,
  vercel: Rocket,
  stripe: CreditCard,
  discord: MessagesSquare,
};

export function SettingsDialog() {
  const open = useTYC((s) => s.settingsOpen);
  const setOpen = useTYC((s) => s.setSettingsOpen);
  const [section, setSection] = useState<SectionId>("general");
  const titleId = useId();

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
          <ConnectionSummary />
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
                mcpPanel={<McpSection />}
                datadogPanel={<DatadogSection />}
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

function ConnectionSummary() {
  const apps = useIntegrations((s) => s.apps);
  const servers = useIntegrations((s) => s.servers);
  const attached = useIntegrations((s) => s.datadog.attached);
  const live = servers.filter((server) => server.enabled && server.status === "ok").length;
  return (
    <p className="hidden text-right text-xs text-mist tabular-nums md:block">
      {apps.length} apps
      <span className="mx-1.5 text-dim">·</span>
      {live} MCP
      <span className="mx-1.5 text-dim">·</span>
      {attached ? "Datadog on" : "Datadog off"}
    </p>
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
        body="Chats, sites, the crew board, knowledge, and projects save on the TYC server. Keys for Datadog and MCP stay in this browser and are never stored."
      />
      <div className="grid gap-3 sm:grid-cols-2">
        <Stat label="Active model" value={findModel(model).name} />
        <Stat label="Session usage" value={`${formatCompact(tokensUsed)} tokens · ${lastLatency.toFixed(1)}s`} />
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
  const apps = useIntegrations((s) => s.apps);
  const toggleApp = useIntegrations((s) => s.toggleApp);
  const setApps = useIntegrations((s) => s.setApps);
  const allOn = apps.length === APP_CATALOG.length;

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <SectionIntro
          title="Linked apps"
          body="These names are context for the crew and for Datadog tags. They are not logins. No API key is required to link an app."
        />
        <div className="flex shrink-0 gap-2">
          <Button
            variant="primary"
            size="sm"
            disabled={allOn}
            onClick={() => {
              setApps([...ALL_APP_IDS]);
              toast.success("All apps linked to TYC AI");
            }}
          >
            Connect all
          </Button>
          <Button variant="subtle" size="sm" disabled={apps.length === 0} onClick={() => setApps([])}>
            Clear
          </Button>
        </div>
      </div>
      <ul className="grid gap-2 sm:grid-cols-2">
        {APP_CATALOG.map((app) => {
          const on = apps.includes(app.id);
          const Icon = APP_ICONS[app.id];
          return (
            <li key={app.id}>
              <button
                type="button"
                aria-pressed={on}
                onClick={() => toggleApp(app.id)}
                className={cn(
                  "flex w-full items-center gap-3 rounded-2xl border px-3 py-3 text-left",
                  on ? "border-line bg-raised" : "border-line bg-void hover:bg-raised",
                )}
              >
                <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-panel text-ink">
                  <Icon className="size-4" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium">{app.name}</span>
                  <span className="block truncate text-xs text-mist">{app.detail}</span>
                </span>
                <span className={cn("text-xs", on ? "text-ok" : "text-dim")}>{on ? "Linked" : "Off"}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function McpSection() {
  const servers = useIntegrations((s) => s.servers);
  const addServer = useIntegrations((s) => s.addServer);
  const removeServer = useIntegrations((s) => s.removeServer);
  const toggleServer = useIntegrations((s) => s.toggleServer);
  const markServer = useIntegrations((s) => s.markServer);
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [showToken, setShowToken] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [discoveredTools, setDiscoveredTools] = useState<
    Record<string, { name: string; description: string }[]>
  >({});

  async function testServer(id: string, endpoint: string, secret: string) {
    setBusy(id);
    try {
      const result = await probeMcp(endpoint, secret);
      markServer(id, "ok", result.detail);
      toast.success(result.detail);
    } catch (err) {
      const message = err instanceof Error ? err.message : "The server did not respond.";
      markServer(id, "error", message);
      setError(message);
    } finally {
      setBusy(null);
    }
  }

  async function inspectTools(id: string, endpoint: string, secret: string) {
    setBusy(`tools-${id}`);
    setError("");
    try {
      const res = await fetch("/api/mcp/tools", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "list", url: endpoint, token: secret }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        serverName?: string;
        tools?: { name: string; description: string }[];
        error?: string;
      };
      if (!res.ok || !data.ok) {
        setError(data.error || "Sign in or verify MCP endpoint supports JSON-RPC tools/list.");
        return;
      }
      setDiscoveredTools((prev) => ({ ...prev, [id]: data.tools ?? [] }));
      toast.success(`Listed ${(data.tools ?? []).length} MCP tools from ${data.serverName || endpoint}`);
    } catch {
      setError("Failed to query /api/mcp/tools.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-4">
      <SectionIntro
        title="MCP servers"
        body="Add a public https endpoint. TYC runs the MCP initialize handshake and keeps the bearer token in this browser."
      />
      <form
        className="space-y-3 rounded-3xl border border-line bg-void p-4"
        onSubmit={(event) => {
          event.preventDefault();
          setError("");
          const nextName = name.trim();
          const nextUrl = url.trim();
          if (!nextName) {
            setError("Name the server.");
            return;
          }
          if (!nextUrl.startsWith("https://")) {
            setError("MCP servers have to be https.");
            return;
          }
          const id = addServer({ name: nextName, url: nextUrl, token: token.trim() });
          setName("");
          setUrl("");
          setToken("");
          void testServer(id, nextUrl, token.trim());
        }}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name" value={name} onChange={setName} placeholder="Docs" autoComplete="off" />
          <Field
            label="Endpoint"
            value={url}
            onChange={setUrl}
            placeholder="https://mcp.example.com/mcp"
            autoComplete="off"
          />
        </div>
        <Field
          label="Bearer token"
          value={token}
          onChange={setToken}
          placeholder="Optional"
          type={showToken ? "text" : "password"}
          autoComplete="off"
          trailing={
            <button
              type="button"
              className="grid size-8 place-items-center text-mist hover:text-ink"
              aria-label={showToken ? "Hide token" : "Show token"}
              onClick={() => setShowToken((value) => !value)}
            >
              {showToken ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
            </button>
          }
        />
        {error && <p className="text-sm text-danger">{error}</p>}
        <Button type="submit" variant="primary" disabled={busy === "new" || busy !== null}>
          <Plus className="size-4" />
          Add and test
        </Button>
      </form>

      {servers.length === 0 ? (
        <p className="text-sm text-mist">No servers yet. A reachable MCP endpoint shows up here after the handshake.</p>
      ) : (
        <ul className="space-y-2">
          {servers.map((server) => (
            <li key={server.id} className="rounded-2xl border border-line bg-void px-3 py-3">
              <div className="flex items-start gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-medium">{server.name}</span>
                    <StatusPill status={server.status} />
                  </div>
                  <p className="mt-0.5 truncate font-mono text-xs text-mist">{server.url}</p>
                  {server.detail && <p className="mt-1 text-xs text-mist">{server.detail}</p>}
                  {server.token && <p className="mt-1 text-xs text-dim">Token saved on this device</p>}
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    variant="subtle"
                    size="sm"
                    aria-pressed={server.enabled}
                    aria-label={server.enabled ? `Disable ${server.name}` : `Enable ${server.name}`}
                    onClick={() => toggleServer(server.id)}
                  >
                    {server.enabled ? "On" : "Off"}
                  </Button>
                  <Button
                    variant="ghost"
                    size="iconSm"
                    aria-label={`Retest ${server.name}`}
                    disabled={busy === server.id}
                    onClick={() => {
                      setError("");
                      void testServer(server.id, server.url, server.token);
                    }}
                  >
                    <RefreshCw className={cn("size-4", busy === server.id && "animate-spin")} />
                  </Button>
                  <Button
                    variant="subtle"
                    size="sm"
                    disabled={busy === `tools-${server.id}`}
                    onClick={() => void inspectTools(server.id, server.url, server.token)}
                  >
                    {busy === `tools-${server.id}` ? "Listing..." : "Tools"}
                  </Button>
                  <Button
                    variant="ghost"
                    size="iconSm"
                    aria-label={`Remove ${server.name}`}
                    onClick={() => removeServer(server.id)}
                  >
                    <Trash2 className="size-4" />
                  </Button>
                </div>
              </div>
              {discoveredTools[server.id]?.length ? (
                <div className="mt-2 space-y-1 border-t border-line pt-2 text-[11px] text-mist">
                  <div className="font-mono text-[10px] text-dim uppercase">
                    Discovered Tools ({discoveredTools[server.id].length})
                  </div>
                  {discoveredTools[server.id].slice(0, 6).map((t) => (
                    <div key={t.name} className="truncate font-mono">
                      <span className="text-ink">{t.name}</span>
                      {t.description ? ` — ${t.description}` : ""}
                    </div>
                  ))}
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function DatadogSection() {
  const apps = useIntegrations((s) => s.apps);
  const setApps = useIntegrations((s) => s.setApps);
  const datadog = useIntegrations((s) => s.datadog);
  const setDatadog = useIntegrations((s) => s.setDatadog);
  const [showApi, setShowApi] = useState(false);
  const [showApp, setShowApp] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const allOn = apps.length === APP_CATALOG.length;
  const linked = APP_CATALOG.filter((app) => apps.includes(app.id));

  async function attach(nextApps: AppId[]) {
    setError("");
    if (datadog.apiKey.trim().length < 8) {
      setError("Add the Datadog API key.");
      return;
    }
    setApps(nextApps);
    setBusy(true);
    try {
      const result = await attachDatadogProject({
        site: datadog.site,
        apiKey: datadog.apiKey.trim(),
        appKey: datadog.appKey.trim(),
        service: datadog.service.trim() || "tyc-ai",
        env: datadog.env.trim() || "production",
        apps: nextApps,
      });
      setDatadog({
        attached: true,
        eventPosted: result.eventPosted,
        detail: result.detail,
        checkedAt: Date.now(),
        service: datadog.service.trim() || "tyc-ai",
        env: datadog.env.trim() || "production",
      });
      toast.success(result.detail);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Datadog did not accept the project.";
      setDatadog({ attached: false, eventPosted: false, detail: message, checkedAt: Date.now() });
      setError(message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <SectionIntro
        title="Datadog"
        body={`Attach ${TYC_PROJECT} to your Datadog site. The project event is tagged with every linked app. Keys stay in this browser and are sent only when you attach.`}
      />
      <div className="space-y-3 rounded-3xl border border-line bg-void p-4">
        <label className="block text-xs text-mist">
          Site
          <select
            value={datadog.site}
            onChange={(event) =>
              setDatadog({
                site: event.target.value as DatadogSite,
                attached: false,
                eventPosted: false,
              })
            }
            className="mt-1 h-11 w-full rounded-lg border border-line bg-panel px-3 text-sm text-ink outline-none focus-visible:ring-2 focus-visible:ring-ink/30"
          >
            {DATADOG_SITES.map((site) => (
              <option key={site.id} value={site.id}>
                {site.label} · {site.id}
              </option>
            ))}
          </select>
        </label>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field
            label="API key"
            value={datadog.apiKey}
            type={showApi ? "text" : "password"}
            autoComplete="off"
            placeholder="Required"
            onChange={(apiKey) => setDatadog({ apiKey, attached: false, eventPosted: false })}
            trailing={
              <button
                type="button"
                className="grid size-8 place-items-center text-mist hover:text-ink"
                aria-label={showApi ? "Hide API key" : "Show API key"}
                onClick={() => setShowApi((value) => !value)}
              >
                {showApi ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
              </button>
            }
          />
          <Field
            label="Application key"
            value={datadog.appKey}
            type={showApp ? "text" : "password"}
            autoComplete="off"
            placeholder="Needed to post the project event"
            onChange={(appKey) => setDatadog({ appKey, attached: false, eventPosted: false })}
            trailing={
              <button
                type="button"
                className="grid size-8 place-items-center text-mist hover:text-ink"
                aria-label={showApp ? "Hide application key" : "Show application key"}
                onClick={() => setShowApp((value) => !value)}
              >
                {showApp ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
              </button>
            }
          />
          <Field
            label="Service"
            value={datadog.service}
            autoComplete="off"
            onChange={(service) => setDatadog({ service, attached: false })}
          />
          <Field
            label="Environment"
            value={datadog.env}
            autoComplete="off"
            onChange={(env) => setDatadog({ env, attached: false })}
          />
        </div>

        <div>
          <div className="text-xs text-mist">Apps on this attachment</div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {linked.length === 0 ? (
              <span className="text-sm text-dim">None yet. Connect all, then attach.</span>
            ) : (
              linked.map((app) => (
                <span key={app.id} className="rounded-md bg-raised px-2 py-1 text-xs text-ink">
                  {app.name}
                </span>
              ))
            )}
          </div>
        </div>

        {datadog.detail && (
          <p className={cn("flex items-start gap-2 text-sm", datadog.attached ? "text-ok" : "text-mist")}>
            {datadog.attached && <Check className="mt-0.5 size-4 shrink-0" />}
            <span>{datadog.detail}</span>
          </p>
        )}
        {error && <p className="text-sm text-danger">{error}</p>}

        <div className="flex flex-col gap-2 sm:flex-row">
          <Button variant="primary" disabled={busy} onClick={() => void attach(allOn ? apps : [...ALL_APP_IDS])}>
            {busy ? "Attaching…" : allOn ? (datadog.attached ? "Update attachment" : "Attach TYC AI") : "Connect all and attach"}
          </Button>
          {!allOn && apps.length > 0 && (
            <Button variant="subtle" disabled={busy} onClick={() => void attach(apps)}>
              Attach linked apps only
            </Button>
          )}
        </div>
      </div>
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

function Field({
  label,
  value,
  onChange,
  placeholder,
  type = "text",
  autoComplete,
  trailing,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  type?: string;
  autoComplete?: string;
  trailing?: ReactNode;
}) {
  return (
    <label className="block text-xs text-mist">
      {label}
      <span className="mt-1 flex h-11 items-center rounded-lg border border-line bg-panel pr-1 focus-within:ring-2 focus-within:ring-ink/30">
        <input
          value={value}
          type={type}
          placeholder={placeholder}
          autoComplete={autoComplete}
          onChange={(event) => onChange(event.target.value)}
          className="h-full min-w-0 flex-1 bg-transparent px-3 text-sm text-ink outline-none placeholder:text-dim"
        />
        {trailing}
      </span>
    </label>
  );
}

function StatusPill({ status }: { status: "idle" | "ok" | "error" }) {
  const label = status === "ok" ? "Reachable" : status === "error" ? "Failed" : "Untested";
  return (
    <span
      className={cn(
        "rounded-md px-1.5 py-0.5 text-[10px] font-medium",
        status === "ok" && "bg-ok/15 text-ok",
        status === "error" && "bg-danger/15 text-danger",
        status === "idle" && "bg-raised text-dim",
      )}
    >
      {label}
    </span>
  );
}
