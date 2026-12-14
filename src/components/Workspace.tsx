import { useEffect } from "react";
import { Menu } from "lucide-react";
import { authEnabled } from "@/lib/auth/client";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { useCrew } from "@/lib/crew-store";
import { useIdeStore } from "@/lib/ide-store";
import { useIntegrations } from "@/lib/integrations-store";
import { useLibrary } from "@/lib/library-store";
import { usePreferencesStore } from "@/lib/preferences-store";
import { useTYC } from "@/lib/store";
import { startWorkspaceSync } from "@/lib/workspace-sync";
import { KnowledgeHub, ProjectsView, SitesView } from "./AppViews";
import { BotsFloor } from "./BotsFloor";
import { ChatWindow } from "./ChatWindow";
import { CommandPalette } from "./CommandPalette";
import { CrewRoom } from "./CrewRoom";
import { GroupRoom } from "./GroupRoom";
import { LogoGlyph } from "./Logo";
import { SettingsDialog } from "./SettingsDialog";
import { Sidebar } from "./Sidebar";
import { WebsitePreview } from "./WebsitePreview";
import {
  AgentsDirectoryView,
  AnalyticsView,
  DeploymentView,
  GitHubPanelView,
  MarketplaceView,
  ModelsGatewayView,
  SkillsExplorerView,
  TestingView,
} from "./ide/IdeFeatureViews";
import { CustomAgentBuilder } from "./ide/CustomAgentBuilder";
import { DeployReadinessPanel } from "./ide/DeployReadinessPanel";
import { DesktopOnboardingAndEvents } from "./ide/DesktopOnboardingAndEvents";
import { GitSyncPanel } from "./ide/GitSyncPanel";
import { CommandCentreView } from "./ide/CommandCentreView";
import { IdeWorkspace } from "./ide/IdeWorkspace";
import { McpManagementView } from "./ide/McpManagementView";
import { TopNav } from "./ide/TopNav";
import { WorkspaceAuthGate } from "./ide/WorkspaceAuthGate";

export function Workspace() {
  const view = useTYC((s) => s.view);
  const setSidebarOpen = useTYC((s) => s.setSidebarOpen);
  const previewOpen = useTYC((s) => s.previewOpen);
  const branch = useIdeStore((s) => s.ideStatus?.branch);
  const { user, isPending } = useCurrentUserState();
  const checkingSession = authEnabled && isPending;
  const lockedOut = authEnabled && !isPending && !user;
  const isAuthenticated = !authEnabled || Boolean(user);

  useEffect(() => {
    usePreferencesStore.getState().applyDomPreferences();
    if (authEnabled && (isPending || !user)) {
      return;
    }

    let stop = () => {};
    let cancel = false;
    void useIdeStore.getState().loadStatus();
    if (useIdeStore.getState().tree.length === 0) {
      void useIdeStore.getState().loadTree();
    }
    void (async () => {
      await Promise.all([
        useTYC.persist.rehydrate(),
        useCrew.persist.rehydrate(),
        useIntegrations.persist.rehydrate(),
        useLibrary.persist.rehydrate(),
        useIdeStore.persist.rehydrate(),
        usePreferencesStore.persist.rehydrate(),
      ]);
      if (cancel) return;
      usePreferencesStore.getState().applyDomPreferences();
      void usePreferencesStore.getState().loadFromServer();
      stop = startWorkspaceSync();
    })();
    return () => {
      cancel = true;
      stop();
    };
  }, [isPending, user]);

  if (checkingSession) {
    return (
      <main className="grid min-h-dvh place-items-center bg-void text-ink">
        <div className="flex flex-col items-center gap-3 text-center">
          <LogoGlyph className="size-8 animate-pulse" />
          <p className="text-xs tracking-[0.14em] text-mist uppercase">
            Initializing THRYVEXA Workstation...
          </p>
        </div>
        <DesktopOnboardingAndEvents authenticated={false} />
      </main>
    );
  }

  if (lockedOut) {
    return (
      <>
        <WorkspaceAuthGate />
        <DesktopOnboardingAndEvents authenticated={false} />
      </>
    );
  }

  const showLegacyPreviewDrawer = previewOpen && view !== "ide";

  return (
    <div className="flex h-dvh overflow-hidden bg-void text-ink">
      <Sidebar />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {/* Mobile Header (< 1024px) */}
        <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-line bg-panel px-3 lg:hidden">
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              className="grid size-10 shrink-0 place-items-center rounded-lg text-ink"
              aria-label="Open menu"
              onClick={() => setSidebarOpen(true)}
            >
              <Menu className="size-5" />
            </button>
            <LogoGlyph className="size-6 shrink-0" />
            <div
              className="truncate text-sm font-bold tracking-[0.12em] uppercase"
              style={{ fontFamily: "var(--font-display)" }}
            >
              THRYVEXA
            </div>
          </div>
          {branch ? (
            <span className="max-w-32 truncate rounded border border-line bg-void px-2 py-0.5 font-mono text-[10px] text-mist">
              {branch}
            </span>
          ) : null}
        </div>

        {/* Desktop IDE Top Bar */}
        <TopNav />

        {view === "ide" && <IdeWorkspace />}
        {view === "command" && <CommandCentreView />}
        {view === "home" && <ChatWindow />}
        {(view === "knowledge" || view === "memory") && <KnowledgeHub />}
        {view === "sites" && <SitesView />}
        {view === "bots" && <BotsFloor />}
        {view === "crew" && <CrewRoom />}
        {view === "group" && <GroupRoom />}
        {view === "projects" && <ProjectsView />}
        {view === "agents" && (
          <div className="custom-scroll min-h-0 flex-1 overflow-y-auto">
            <AgentsDirectoryView />
            <div className="mx-auto w-full max-w-6xl px-6 pb-8">
              <CustomAgentBuilder />
            </div>
          </div>
        )}
        {view === "marketplace" && <MarketplaceView />}
        {view === "models" && <ModelsGatewayView />}
        {view === "skills" && <SkillsExplorerView />}
        {view === "github" && (
          <div className="custom-scroll min-h-0 flex-1 overflow-y-auto">
            <GitHubPanelView />
            <div className="mx-auto w-full max-w-6xl px-6 pb-8">
              <GitSyncPanel />
            </div>
          </div>
        )}
        {view === "testing" && <TestingView />}
        {view === "deployment" && (
          <div className="custom-scroll min-h-0 flex-1 overflow-y-auto">
            <DeploymentView />
            <div className="mx-auto w-full max-w-6xl px-6 pb-8">
              <DeployReadinessPanel />
            </div>
          </div>
        )}
        {view === "mcp" && <McpManagementView />}
        {view === "analytics" && <AnalyticsView />}
      </div>

      {showLegacyPreviewDrawer && (
        <div className="hidden min-h-0 md:flex">
          <WebsitePreview />
        </div>
      )}
      {showLegacyPreviewDrawer && (
        <div className="fixed inset-0 z-40 flex flex-col bg-void md:hidden">
          <WebsitePreview />
        </div>
      )}

      <CommandPalette />
      <DesktopOnboardingAndEvents authenticated={isAuthenticated} />
      <SettingsDialog />
    </div>
  );
}
