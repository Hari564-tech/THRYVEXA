import {
  AppWindow,
  BarChart3,
  BookOpen,
  Bot,
  Code2,
  Cpu,
  FolderKanban,
  GitBranch,
  MessageSquare,
  MessageSquarePlus,
  MessagesSquare,
  PanelLeft,
  Rocket,
  Search,
  Server,
  Settings,
  Sparkles,
  Store,
  TestTube2,
  Trash2,
  Users,
  Workflow,
  Wrench,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useIdeStore } from "@/lib/ide-store";
import { useTYC } from "@/lib/store";
import type { AppView } from "@/lib/types";
import { cn } from "@/lib/utils";
import { LogoLockup } from "./Logo";
import { UserProfile } from "./UserProfile";

const IDE_NAV: { id: AppView; label: string; icon: LucideIcon }[] = [
  { id: "ide", label: "Workspace", icon: Code2 },
  { id: "command", label: "Command Centre", icon: Workflow },
  { id: "projects", label: "Projects", icon: FolderKanban },
  { id: "agents", label: "Agents", icon: Bot },
  { id: "marketplace", label: "Marketplace", icon: Store },
  { id: "models", label: "Models", icon: Cpu },
  { id: "skills", label: "Skills", icon: Wrench },
  { id: "knowledge", label: "Memory", icon: BookOpen },
  { id: "github", label: "GitHub", icon: GitBranch },
  { id: "testing", label: "Testing", icon: TestTube2 },
  { id: "deployment", label: "Deployment", icon: Rocket },
  { id: "analytics", label: "Analytics", icon: BarChart3 },
];

const TYC_ROOMS_NAV: { id: AppView; label: string; icon: LucideIcon }[] = [
  { id: "home", label: "Chat", icon: MessageSquare },
  { id: "crew", label: "Crew board", icon: Users },
  { id: "group", label: "Group bots", icon: MessagesSquare },
  { id: "bots", label: "TYC Bots", icon: Sparkles },
  { id: "sites", label: "Sites", icon: AppWindow },
];

export function Sidebar() {
  const view = useTYC((s) => s.view);
  const setView = useTYC((s) => s.setView);
  const newChat = useTYC((s) => s.newChat);
  const conversations = useTYC((s) => s.conversations);
  const activeId = useTYC((s) => s.activeId);
  const selectConversation = useTYC((s) => s.selectConversation);
  const deleteConversation = useTYC((s) => s.deleteConversation);
  const collapsed = useTYC((s) => s.sidebarCollapsed);
  const toggle = useTYC((s) => s.toggleSidebarCollapsed);
  const mobileOpen = useTYC((s) => s.sidebarOpen);
  const setSidebarOpen = useTYC((s) => s.setSidebarOpen);
  const setCommandOpen = useTYC((s) => s.setCommandOpen);
  const setSettingsOpen = useTYC((s) => s.setSettingsOpen);

  const openExplorerFiles = () => {
    setView("ide");
    useIdeStore.getState().setExplorerTab("files");
    useIdeStore.getState().setMobilePane("explorer");
  };

  return (
    <>
      {mobileOpen && (
        <button
          type="button"
          className="fixed inset-0 z-30 bg-black/60 lg:hidden"
          aria-label="Close sidebar"
          onClick={() => setSidebarOpen(false)}
        />
      )}
      <aside
        className={cn(
          "z-40 h-full min-h-0 shrink-0 flex-col border-r border-line bg-panel",
          collapsed ? "w-14" : "w-56",
          mobileOpen
            ? "flex max-lg:fixed max-lg:inset-y-0 max-lg:left-0 max-lg:z-40 max-lg:w-64"
            : "max-lg:hidden lg:flex",
        )}
      >
        <div className={cn("flex h-11 items-center gap-2 border-b border-line px-2.5", collapsed && "justify-center px-1.5")}>
          {!collapsed ? <LogoLockup collapsed={false} /> : null}
          <button
            type="button"
            className="ml-auto inline-flex size-8 items-center justify-center rounded-md text-mist hover:bg-raised hover:text-ink"
            onClick={toggle}
            aria-label="Collapse sidebar"
          >
            <PanelLeft className="size-4" />
          </button>
        </div>

        <div className="space-y-1 p-2">
          <button
            type="button"
            onClick={() => {
              useTYC.getState().setMode("agent");
              newChat();
            }}
            className={cn(
              "flex h-9 w-full items-center gap-2 rounded-lg bg-raised px-2.5 text-xs font-medium text-ink hover:bg-hover",
              collapsed && "justify-center px-0",
            )}
          >
            <MessageSquarePlus className="size-4 shrink-0 text-accent" />
            {!collapsed && "New chat"}
          </button>
          <button
            type="button"
            onClick={() => setCommandOpen(true)}
            className={cn(
              "flex h-9 w-full items-center gap-2 rounded-lg px-2.5 text-xs text-mist hover:bg-raised hover:text-ink",
              collapsed && "justify-center px-0",
            )}
          >
            <Search className="size-4 shrink-0" />
            {!collapsed && (
              <>
                <span className="flex-1 text-left">Search</span>
                <kbd className="rounded bg-void px-1.5 py-0.5 font-mono text-[10px] text-dim">⌘K</kbd>
              </>
            )}
          </button>
        </div>

        <nav className="custom-scroll min-h-0 flex-1 overflow-y-auto px-2 pb-3">
          {!collapsed && (
            <div className="px-2 pb-1 text-[10px] font-medium tracking-wider text-dim uppercase">IDE & Platform</div>
          )}
          <div className="space-y-0.5">
            {IDE_NAV.map((item) => {
              const Icon = item.icon;
              const selected = view === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  title={item.label}
                  aria-current={selected ? "page" : undefined}
                  onClick={() => setView(item.id)}
                  className={cn(
                    "tvx-interactive relative flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-xs",
                    selected
                      ? "bg-raised font-medium text-ink before:absolute before:top-1.5 before:bottom-1.5 before:left-0 before:w-0.5 before:rounded-full before:bg-accent"
                      : "text-mist hover:bg-raised hover:text-ink",
                    collapsed && "justify-center px-0",
                  )}
                >
                  <Icon className={cn("size-4 shrink-0", selected && "text-accent")} />
                  {!collapsed && <span className="truncate">{item.label}</span>}
                </button>
              );
            })}
            <button
              type="button"
              title="Files"
              onClick={openExplorerFiles}
              className={cn(
                "tvx-interactive flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-xs text-mist hover:bg-raised hover:text-ink",
                collapsed && "justify-center px-0",
              )}
            >
              <Code2 className="size-4 shrink-0" />
              {!collapsed && <span className="truncate">Files</span>}
            </button>
            <button
              type="button"
              title="MCP Integrations"
              aria-current={view === "mcp" ? "page" : undefined}
              onClick={() => setView("mcp")}
              className={cn(
                "tvx-interactive flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-xs",
                view === "mcp"
                  ? "bg-accent/15 font-medium text-ink ring-1 ring-accent/25"
                  : "text-mist hover:bg-raised hover:text-ink",
                collapsed && "justify-center px-0",
              )}
            >
              <Server className={cn("size-4 shrink-0", view === "mcp" && "text-accent")} />
              {!collapsed && <span className="truncate">MCP</span>}
            </button>
          </div>

          {!collapsed && (
            <div className="mt-4 px-2 pb-1 text-[10px] font-medium tracking-wider text-dim uppercase">Traya Core</div>
          )}
          <div className="mt-0.5 space-y-0.5">
            {TYC_ROOMS_NAV.map((item) => {
              const Icon = item.icon;
              const selected = view === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  title={item.label}
                  aria-current={selected ? "page" : undefined}
                  onClick={() => setView(item.id)}
                  className={cn(
                    "tvx-interactive relative flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-xs",
                    selected
                      ? "bg-raised font-medium text-ink before:absolute before:top-1.5 before:bottom-1.5 before:left-0 before:w-0.5 before:rounded-full before:bg-accent"
                      : "text-mist hover:bg-raised hover:text-ink",
                    collapsed && "justify-center px-0",
                  )}
                >
                  <Icon className={cn("size-4 shrink-0", selected && "text-accent")} />
                  {!collapsed && <span className="truncate">{item.label}</span>}
                </button>
              );
            })}
          </div>

          {!collapsed && conversations.length > 0 && (
            <div className="mt-4">
              <div className="px-2 pb-1 text-[10px] font-medium tracking-wider text-dim uppercase">Chats</div>
              <div className="space-y-0.5">
                {conversations.slice(0, 8).map((c) => (
                  <div
                    key={c.id}
                    className={cn(
                      "group relative rounded-lg",
                      activeId === c.id ? "bg-raised" : "hover:bg-raised",
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => selectConversation(c.id)}
                      className="block w-full truncate px-2.5 py-1.5 pr-7 text-left text-xs text-mist hover:text-ink"
                    >
                      {c.title}
                    </button>
                    <button
                      type="button"
                      className="absolute top-0.5 right-1 hidden size-6 items-center justify-center rounded text-mist hover:text-danger group-hover:flex"
                      aria-label={`Delete ${c.title}`}
                      onClick={() => deleteConversation(c.id)}
                    >
                      <Trash2 className="size-3" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </nav>

        <div className="border-t border-line p-2">
          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            className={cn(
              "mb-1 flex h-9 w-full items-center gap-2 rounded-lg px-2.5 text-xs text-mist hover:bg-raised hover:text-ink",
              collapsed && "justify-center px-0",
            )}
          >
            <Settings className="size-4 shrink-0" />
            {!collapsed && "Settings"}
          </button>
          <UserProfile collapsed={collapsed} />
        </div>
      </aside>
    </>
  );
}
