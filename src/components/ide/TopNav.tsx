import { Link } from "@tanstack/react-router";
import {
  Activity,
  FolderOpen,
  GitBranch,
  LogIn,
  LogOut,
  PanelBottom,
  PanelLeft,
  PanelRight,
  Rocket,
  Settings,
  Share2,
  User,
  Workflow,
} from "lucide-react";
import { toast } from "sonner";
import { switchDesktopWorkspaceFolder, useNexusDesktop } from "@/lib/desktop-bridge";
import { authEnabled, signOut } from "@/lib/auth/client";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { useIdeStore } from "@/lib/ide-store";
import { useLibrary } from "@/lib/library-store";
import { useTYC } from "@/lib/store";
import { useCrew } from "@/lib/crew-store";
import { cn } from "@/lib/utils";
import { LogoGlyph } from "../Logo";
import { ModelPicker } from "../ModelPicker";

export function TopNav() {
  const view = useTYC((s) => s.view);
  const setView = useTYC((s) => s.setView);
  const setSettingsOpen = useTYC((s) => s.setSettingsOpen);
  const isThinking = useTYC((s) => s.isThinking);
  const crewRunning = useCrew((s) => s.running);
  const libraryProjects = useLibrary((s) => s.projects);

  const ideStatus = useIdeStore((s) => s.ideStatus);
  const workspaceScope = useIdeStore((s) => s.workspaceScope);
  const desktop = useNexusDesktop();
  const setWorkspaceScope = useIdeStore((s) => s.setWorkspaceScope);
  const activeWorkspaceName = useIdeStore((s) => s.activeWorkspaceName);
  const setActiveWorkspaceName = useIdeStore((s) => s.setActiveWorkspaceName);
  const routingMode = useIdeStore((s) => s.routingMode);
  const leftOpen = useIdeStore((s) => s.leftExplorerOpen);
  const rightOpen = useIdeStore((s) => s.rightPanelOpen);
  const bottomOpen = useIdeStore((s) => s.bottomPanelOpen);
  const setLeftOpen = useIdeStore((s) => s.setLeftExplorerOpen);
  const setRightOpen = useIdeStore((s) => s.setRightPanelOpen);
  const setBottomOpen = useIdeStore((s) => s.setBottomPanelOpen);
  const { user, isPending } = useCurrentUserState();

  const running = isThinking || crewRunning;
  const aiOnline = Boolean(ideStatus?.llm?.ai);

  const shareWorkspace = async () => {
    try {
      const summary = `THRYVEXA · ${activeWorkspaceName} (branch: ${ideStatus?.branch ?? "local"}) · Powered by Traya Yukti Core`;
      if (navigator.share) {
        await navigator.share({ title: "THRYVEXA", text: summary, url: window.location.href });
      } else {
        await navigator.clipboard.writeText(window.location.href);
        toast.success("Workspace URL copied");
      }
    } catch {
      /* user cancelled */
    }
  };

  return (
    <header className="hidden h-11 shrink-0 items-center justify-between gap-2 overflow-hidden border-b border-line bg-panel px-2.5 lg:flex">
      <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
        <button
          type="button"
          onClick={() => setView("ide")}
          className="tvx-interactive flex shrink-0 items-center gap-2 rounded-md px-1.5 py-1 hover:bg-raised"
          title="THRYVEXA — Autonomous AI Development Platform · Build Beyond Limits. · Powered by Traya Yukti Core"
        >
          <LogoGlyph className="size-5 shrink-0" />
          <span
            className="whitespace-nowrap text-xs font-bold tracking-[0.12em] text-ink uppercase"
            style={{ fontFamily: "var(--font-display)" }}
          >
            THRYVEXA
          </span>
          <span className="hidden rounded border border-line bg-void px-1.5 py-0.5 text-[9px] font-medium tracking-wider text-mist uppercase 2xl:inline">
            Traya Yukti Core
          </span>
        </button>

        <span className="h-4 w-px shrink-0 bg-line" aria-hidden />

        <select
          aria-label="Select active project"
          value={activeWorkspaceName}
          onChange={(e) => setActiveWorkspaceName(e.target.value)}
          className="h-7 w-28 shrink-0 truncate rounded-md border border-line bg-void px-2 text-xs text-ink outline-none focus:border-accent xl:w-36"
          title="Switch active repository or saved project"
        >
          <option value={activeWorkspaceName}>{activeWorkspaceName}</option>
          {libraryProjects
            .filter((p) => p.name !== activeWorkspaceName)
            .map((p) => (
              <option key={p.id} value={p.name}>
                {p.name}
              </option>
            ))}
        </select>

        {desktop ? (
          <button
            type="button"
            onClick={() => {
              void desktop.openFolderDialog().then(async (chosen) => {
                if (chosen) {
                  const res = await switchDesktopWorkspaceFolder(chosen);
                  if (res.ok) {
                    useIdeStore.setState({ tabs: [], activeTabPath: null });
                    await Promise.all([useIdeStore.getState().loadTree(), useIdeStore.getState().loadStatus()]);
                    toast.success(`Opened workspace: ${res.path}`);
                  }
                }
              });
            }}
            className="hidden h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-line bg-void px-2 text-[11px] text-ink hover:bg-raised xl:inline-flex"
            title="Open local project folder on disk"
          >
            <FolderOpen className="size-3.5 shrink-0 text-accent" />
            <span>Open Folder</span>
          </button>
        ) : null}

        <select
          aria-label="Select workspace environment"
          value={workspaceScope}
          onChange={(e) => setWorkspaceScope(e.target.value as "local" | "cloud-preview")}
          className="hidden h-7 w-20 shrink-0 rounded-md border border-line bg-void px-1.5 text-xs text-mist outline-none focus:border-accent xl:block xl:w-28"
        >
          <option value="local">Local</option>
          <option value="cloud-preview">Cloud Preview</option>
        </select>

        <button
          type="button"
          onClick={() => setView("github")}
          className="inline-flex h-7 min-w-0 max-w-44 shrink items-center gap-1 rounded-md border border-line bg-void px-2 font-mono text-[11px] text-mist hover:bg-raised hover:text-ink"
          title={`Branch: ${ideStatus?.branch ?? "main"}`}
        >
          <GitBranch className="size-3.5 shrink-0 text-accent" />
          <span className="min-w-0 truncate">{ideStatus?.branch ?? "main"}</span>
          {ideStatus && ideStatus.dirtyCount > 0 ? (
            <span className="shrink-0 rounded bg-amber/15 px-1 text-[10px] text-amber">{ideStatus.dirtyCount}</span>
          ) : null}
        </button>
      </div>

      <div className="flex shrink-0 items-center gap-1">
        <div className="flex shrink-0 items-center rounded-md border border-line bg-void pr-1">
          <ModelPicker />
          <button
            type="button"
            onClick={() => setView("models")}
            className="hidden rounded border border-line bg-raised px-1.5 py-0.5 font-mono text-[10px] text-mist uppercase hover:text-ink xl:inline"
            title="Configure Model Gateway routing mode"
          >
            {routingMode}
          </button>
        </div>

        <button
          type="button"
          onClick={() => setSettingsOpen(true)}
          className={cn(
            "inline-flex h-7 shrink-0 items-center gap-1 rounded-md border px-2 text-xs whitespace-nowrap transition-colors hover:border-accent/50",
            running
              ? "border-accent/40 bg-accent/10 text-ink"
              : aiOnline
                ? "border-ok/30 bg-ok/5 text-ok"
                : "border-line bg-void text-mist",
          )}
          title={`${ideStatus?.llm?.note || "Runtime status"} (${ideStatus?.database === "neon" ? "Cloud Postgres" : "Local PGLite DB"}) — click to open NEXUS Settings`}
        >
          <Activity className={cn("size-3.5 shrink-0", running && "animate-pulse text-accent")} />
          <span>
            {running
              ? "Running"
              : aiOnline
                ? ideStatus?.database === "neon"
                  ? "Cloud Ready"
                  : "AI Online"
                : "AI Offline"}
          </span>
        </button>

        {view === "ide" ? (
          <div className="flex shrink-0 items-center gap-0.5 rounded-md border border-line bg-void p-0.5">
            <button
              type="button"
              aria-label="Toggle explorer"
              aria-pressed={leftOpen}
              onClick={() => setLeftOpen(!leftOpen)}
              className={cn(
                "grid size-6 place-items-center rounded text-mist hover:text-ink",
                leftOpen && "bg-raised text-ink",
              )}
              title="Toggle Explorer panel"
            >
              <PanelLeft className="size-3.5" />
            </button>
            <button
              type="button"
              aria-label="Toggle bottom panel"
              aria-pressed={bottomOpen}
              onClick={() => setBottomOpen(!bottomOpen)}
              className={cn(
                "grid size-6 place-items-center rounded text-mist hover:text-ink",
                bottomOpen && "bg-raised text-ink",
              )}
              title="Toggle Bottom panel"
            >
              <PanelBottom className="size-3.5" />
            </button>
            <button
              type="button"
              aria-label="Toggle intelligence and preview panel"
              aria-pressed={rightOpen}
              onClick={() => setRightOpen(!rightOpen)}
              className={cn(
                "grid size-6 place-items-center rounded text-mist hover:text-ink",
                rightOpen && "bg-raised text-ink",
              )}
              title="Toggle Right Intelligence & Preview panel"
            >
              <PanelRight className="size-3.5" />
            </button>
          </div>
        ) : null}

        <button
          type="button"
          onClick={() => setView(view === "command" ? "ide" : "command")}
          className={cn(
            "inline-flex h-7 shrink-0 items-center gap-1 rounded-md border px-2 text-xs font-medium whitespace-nowrap hover:border-accent/50",
            view === "command"
              ? "border-accent/50 bg-accent/15 text-accent"
              : "border-line bg-void text-ink hover:bg-raised",
          )}
          title="Open THRYVEXA Loop Engine · Engineering Command Centre"
        >
          <Workflow className="size-3.5 shrink-0 text-accent" />
          <span className="hidden xl:inline">{view === "command" ? "Editor" : "Loop Engine"}</span>
        </button>

        <button
          type="button"
          onClick={() => void shareWorkspace()}
          title="Share workspace link"
          aria-label="Share workspace"
          className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-line bg-void px-2 text-xs whitespace-nowrap text-mist hover:bg-raised hover:text-ink"
        >
          <Share2 className="size-3.5 shrink-0" />
          <span className="hidden xl:inline">Share</span>
        </button>

        <button
          type="button"
          onClick={() => setView("deployment")}
          className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md bg-accent px-2 text-xs font-medium whitespace-nowrap text-accent-fg hover:opacity-90"
        >
          <Rocket className="size-3.5 shrink-0" />
          <span>Deploy</span>
        </button>

        <button
          type="button"
          aria-label="Open Settings"
          onClick={() => setSettingsOpen(true)}
          className="grid size-7 shrink-0 place-items-center rounded-md border border-line bg-void text-mist hover:bg-raised hover:text-ink"
        >
          <Settings className="size-3.5" />
        </button>

        {authEnabled && !isPending && !user ? (
          <Link
            to="/login"
            className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-accent/40 bg-accent/10 px-2 text-xs font-medium whitespace-nowrap text-ink hover:bg-accent/20"
            title="Sign in or create NEXUS IDE account"
          >
            <LogIn className="size-3.5 shrink-0 text-accent" />
            <span>Sign in</span>
          </Link>
        ) : (
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              aria-label="User account"
              onClick={() => setSettingsOpen(true)}
              title={user?.primaryEmail || user?.displayName || "Developer Account"}
              className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-line bg-void px-2 text-xs whitespace-nowrap text-mist hover:bg-raised hover:text-ink"
            >
              <User className="size-3.5 shrink-0 text-accent" />
              <span className="hidden max-w-24 truncate xl:inline">
                {user?.displayName || "Account"}
              </span>
            </button>
            {authEnabled && user && !user.isDevFallback ? (
              <button
                type="button"
                aria-label="Sign out"
                title="Sign out"
                onClick={() => void signOut("/").catch(() => {})}
                className="grid size-7 shrink-0 place-items-center rounded-md border border-line bg-void text-mist hover:bg-raised hover:text-ink"
              >
                <LogOut className="size-3.5" />
              </button>
            ) : null}
          </div>
        )}
      </div>
    </header>
  );
}
