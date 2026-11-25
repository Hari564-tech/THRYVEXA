import { useEffect } from "react";
import { Menu } from "lucide-react";
import { useTYC } from "@/lib/store";
import { useCrew } from "@/lib/crew-store";
import { useIntegrations } from "@/lib/integrations-store";
import { useLibrary } from "@/lib/library-store";
import { startWorkspaceSync } from "@/lib/workspace-sync";
import { Sidebar } from "./Sidebar";
import { ChatWindow } from "./ChatWindow";
import { CommandPalette } from "./CommandPalette";
import { SettingsDialog } from "./SettingsDialog";
import { KnowledgeHub, ProjectsView, SitesView } from "./AppViews";
import { BotsFloor } from "./BotsFloor";
import { CrewRoom } from "./CrewRoom";
import { GroupRoom } from "./GroupRoom";
import { WebsitePreview } from "./WebsitePreview";
import { LogoGlyph } from "./Logo";

export function Workspace() {
  const view = useTYC((s) => s.view);
  const setSidebarOpen = useTYC((s) => s.setSidebarOpen);
  const previewOpen = useTYC((s) => s.previewOpen);

  useEffect(() => {
    let stop = () => {};
    let cancel = false;
    void (async () => {
      await Promise.all([
        useTYC.persist.rehydrate(),
        useCrew.persist.rehydrate(),
        useIntegrations.persist.rehydrate(),
        useLibrary.persist.rehydrate(),
      ]);
      if (cancel) return;
      stop = startWorkspaceSync();
    })();
    return () => {
      cancel = true;
      stop();
    };
  }, []);

  return (
    <div className="flex h-dvh overflow-hidden bg-void text-ink">
      <Sidebar />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex h-12 shrink-0 items-center gap-2 border-b border-line px-3 lg:hidden">
          <button
            type="button"
            className="grid size-10 place-items-center rounded-lg text-ink"
            aria-label="Open menu"
            onClick={() => setSidebarOpen(true)}
          >
            <Menu className="size-5" />
          </button>
          <LogoGlyph className="h-7 w-7" />
          <div className="text-sm font-semibold">TYC AI</div>
        </div>
        {view === "home" && <ChatWindow />}
        {view === "knowledge" && <KnowledgeHub />}
        {view === "sites" && <SitesView />}
        {view === "bots" && <BotsFloor />}
        {view === "crew" && <CrewRoom />}
        {view === "group" && <GroupRoom />}
        {view === "projects" && <ProjectsView />}
      </div>

      {previewOpen && (
        <div className="hidden min-h-0 md:flex">
          <WebsitePreview />
        </div>
      )}
      {previewOpen && (
        <div className="fixed inset-0 z-40 flex flex-col bg-void md:hidden">
          <WebsitePreview />
        </div>
      )}

      <CommandPalette />
      <SettingsDialog />
    </div>
  );
}
