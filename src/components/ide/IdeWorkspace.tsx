import { useEffect } from "react";
import { AlertCircle, Cpu, GitBranch, Terminal } from "lucide-react";
import { Group, Panel, Separator } from "react-resizable-panels";
import { authEnabled } from "@/lib/auth/client";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { findModel } from "@/lib/models";
import { useIdeStore } from "@/lib/ide-store";
import { useTYC } from "@/lib/store";
import { cn } from "@/lib/utils";
import { BottomPanel } from "./BottomPanel";
import { ExplorerPane } from "./ExplorerPane";
import { MonacoPane } from "./MonacoPane";
import { RightIntelligencePanel } from "./RightIntelligencePanel";

const MOBILE_PANES: { id: "explorer" | "editor" | "bottom" | "intelligence" | "preview"; label: string }[] = [
  { id: "explorer", label: "Files" },
  { id: "editor", label: "Editor" },
  { id: "bottom", label: "Terminal" },
  { id: "intelligence", label: "Agents" },
  { id: "preview", label: "Preview" },
];

export function IdeWorkspace() {
  const leftOpen = useIdeStore((s) => s.leftExplorerOpen);
  const rightOpen = useIdeStore((s) => s.rightPanelOpen);
  const bottomOpen = useIdeStore((s) => s.bottomPanelOpen);
  const panelSizes = useIdeStore((s) => s.panelSizes);
  const setPanelSizes = useIdeStore((s) => s.setPanelSizes);
  const mobilePane = useIdeStore((s) => s.mobilePane);
  const setMobilePane = useIdeStore((s) => s.setMobilePane);
  const setRightTab = useIdeStore((s) => s.setRightTab);
  const treeLength = useIdeStore((s) => s.tree.length);
  const loadTree = useIdeStore((s) => s.loadTree);
  const ideStatus = useIdeStore((s) => s.ideStatus);
  const diagnostics = useIdeStore((s) => s.diagnostics);
  const cursor = useIdeStore((s) => s.cursor);
  const activeTabPath = useIdeStore((s) => s.activeTabPath);
  const tabs = useIdeStore((s) => s.tabs);
  const setBottomTab = useIdeStore((s) => s.setBottomTab);
  const activeWorkspaceName = useIdeStore((s) => s.activeWorkspaceName);
  const model = useTYC((s) => s.model);
  const isThinking = useTYC((s) => s.isThinking);
  const orchestrating = useIdeStore((s) => s.orchestrating);
  const { user, isPending } = useCurrentUserState();
  const canLoadWorkspace = !authEnabled || (!isPending && Boolean(user));
  const activeTab = tabs.find((t) => t.path === activeTabPath) ?? null;

  useEffect(() => {
    if (canLoadWorkspace && treeLength === 0) {
      void loadTree();
    }
  }, [canLoadWorkspace, treeLength, loadTree]);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-void">
      {/* Desktop Multi-Pane Resizable IDE Layout */}
      <div className="hidden min-h-0 flex-1 lg:flex">
        <Group
          orientation="horizontal"
          className="h-full w-full"
          onLayoutChanged={(layout) => {
            const next: Partial<typeof panelSizes> = {};
            if (typeof layout.explorer === "number") next.explorer = Math.round(layout.explorer);
            if (typeof layout.center === "number") next.center = Math.round(layout.center);
            if (typeof layout.intelligence === "number") next.intelligence = Math.round(layout.intelligence);
            if (Object.keys(next).length) setPanelSizes(next);
          }}
        >
          {leftOpen ? (
            <>
              <Panel
                id="explorer"
                defaultSize={`${panelSizes.explorer || 20}%`}
                minSize="14%"
                maxSize="35%"
                className="min-h-0 min-w-0"
              >
                <ExplorerPane />
              </Panel>
              <Separator className="w-1 cursor-col-resize" />
            </>
          ) : null}

          <Panel
            id="center"
            defaultSize={`${leftOpen && rightOpen ? panelSizes.center || 52 : leftOpen || rightOpen ? 72 : 100}%`}
            minSize="30%"
            className="min-h-0 min-w-0"
          >
            <Group
              orientation="vertical"
              className="h-full w-full"
              onLayoutChanged={(layout) => {
                if (typeof layout.bottom === "number") {
                  setPanelSizes({ bottom: Math.round(layout.bottom) });
                }
              }}
            >
              <Panel id="editor" defaultSize={bottomOpen ? `${100 - (panelSizes.bottom || 28)}%` : "100%"} minSize="30%">
                <MonacoPane />
              </Panel>
              {bottomOpen ? (
                <>
                  <Separator className="h-1 cursor-row-resize" />
                  <Panel id="bottom" defaultSize={`${panelSizes.bottom || 28}%`} minSize="16%" maxSize="55%">
                    <BottomPanel />
                  </Panel>
                </>
              ) : null}
            </Group>
          </Panel>

          {rightOpen ? (
            <>
              <Separator className="w-1 cursor-col-resize" />
              <Panel
                id="intelligence"
                defaultSize={`${panelSizes.intelligence || 28}%`}
                minSize="18%"
                maxSize="45%"
                className="min-h-0 min-w-0"
              >
                <RightIntelligencePanel />
              </Panel>
            </>
          ) : null}
        </Group>
      </div>

      {/* Responsive Mobile / Tablet Tabbed IDE Shell (zero overflow on 390px) */}
      <div className="flex min-h-0 flex-1 flex-col lg:hidden">
        <div className="custom-scroll flex shrink-0 gap-1 overflow-x-auto border-b border-line bg-panel px-2 py-1.5">
          {MOBILE_PANES.map((pane) => (
            <button
              key={pane.id}
              type="button"
              onClick={() => {
                setMobilePane(pane.id);
                if (pane.id === "preview") setRightTab("preview");
                if (pane.id === "intelligence") setRightTab("intelligence");
              }}
              className={cn(
                "h-9 shrink-0 rounded-lg px-3 text-xs font-medium",
                mobilePane === pane.id ? "bg-raised text-ink" : "text-mist hover:text-ink",
              )}
            >
              {pane.label}
            </button>
          ))}
        </div>
        <div className="min-h-0 flex-1 overflow-hidden">
          {mobilePane === "explorer" && <ExplorerPane />}
          {mobilePane === "editor" && <MonacoPane />}
          {mobilePane === "bottom" && <BottomPanel />}
          {(mobilePane === "intelligence" || mobilePane === "preview") && <RightIntelligencePanel />}
        </div>
      </div>
      {/* THRYVEXA Application Status Bar */}
      <footer className="flex h-6 shrink-0 items-center justify-between gap-3 border-t border-line bg-panel px-2.5 font-mono text-[10px] text-mist select-none">
        <div className="flex min-w-0 items-center gap-3 overflow-hidden">
          <span className="inline-flex shrink-0 items-center gap-1.5 font-semibold tracking-wider text-ink uppercase">
            <span
              className={cn(
                "size-1.5 rounded-full",
                isThinking || orchestrating ? "bg-accent" : "bg-ok",
              )}
            />
            THRYVEXA
          </span>
          <span className="hidden truncate text-dim sm:inline">{activeWorkspaceName}</span>
          {ideStatus?.branch ? (
            <span className="inline-flex shrink-0 items-center gap-1 text-mist">
              <GitBranch className="size-3 text-accent" />
              <span>{ideStatus.branch}</span>
              {ideStatus.dirtyCount > 0 ? <span className="text-amber">+{ideStatus.dirtyCount}</span> : null}
            </span>
          ) : null}
          <button
            type="button"
            onClick={() => setBottomTab("problems")}
            className="inline-flex shrink-0 items-center gap-1 text-mist hover:text-ink"
            title="View Diagnostics & Problems"
          >
            <AlertCircle className={cn("size-3", diagnostics.length > 0 ? "text-amber" : "text-dim")} />
            <span>{diagnostics.length}</span>
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-3">
          {activeTab ? (
            <span className="hidden sm:inline">
              Ln {cursor.line}, Col {cursor.column} · {activeTab.language.toUpperCase()}
            </span>
          ) : (
            <span className="hidden text-dim md:inline">Build Beyond Limits. · Traya Yukti Core</span>
          )}
          <span className="inline-flex items-center gap-1 text-ink">
            <Cpu className="size-3 text-accent" />
            <span className="max-w-28 truncate">{findModel(model).name}</span>
          </span>
          <button
            type="button"
            onClick={() => setBottomTab("terminal")}
            className="hidden items-center gap-1 text-mist hover:text-ink sm:inline-flex"
            title="Open Terminal"
          >
            <Terminal className="size-3" />
          </button>
        </div>
      </footer>
    </div>
  );
}
