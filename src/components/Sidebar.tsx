import {
  AppWindow,
  BookOpen,
  Bot,
  FolderKanban,
  MessageSquarePlus,
  MessagesSquare,
  PanelLeft,
  Search,
  Settings,
  Trash2,
  Users,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { AppView } from "@/lib/types";
import { useTYC } from "@/lib/store";
import { cn } from "@/lib/utils";
import { UserProfile } from "./UserProfile";
import { LogoLockup } from "./Logo";

const NAV: { id: AppView; label: string; icon: LucideIcon }[] = [
  { id: "crew", label: "Crew", icon: Users },
  { id: "group", label: "Group", icon: MessagesSquare },
  { id: "bots", label: "Bots", icon: Bot },
  { id: "sites", label: "Sites", icon: AppWindow },
  { id: "knowledge", label: "Knowledge", icon: BookOpen },
  { id: "projects", label: "Projects", icon: FolderKanban },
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
  const setMode = useTYC((s) => s.setMode);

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
          collapsed ? "w-16" : "w-60",
          mobileOpen
            ? "flex max-lg:fixed max-lg:inset-y-0 max-lg:left-0 max-lg:z-40 max-lg:w-64"
            : "max-lg:hidden lg:flex",
        )}
      >
        <div className={cn("flex items-center gap-2 px-3 py-3", collapsed && "justify-center px-2")}>
          <LogoLockup collapsed={collapsed} />
          <button
            type="button"
            className="ml-auto hidden size-8 items-center justify-center rounded-md text-mist hover:bg-raised hover:text-ink lg:inline-flex"
            onClick={toggle}
            aria-label="Collapse sidebar"
          >
            <PanelLeft className="size-4" />
          </button>
        </div>

        <div className="px-2">
          <button
            type="button"
            onClick={() => newChat()}
            className={cn(
              "flex h-11 w-full items-center gap-2 rounded-lg bg-raised px-3 text-sm font-medium hover:bg-hover",
              collapsed && "justify-center px-0",
            )}
          >
            <MessageSquarePlus className="size-4" />
            {!collapsed && "New chat"}
          </button>
          <button
            type="button"
            onClick={() => {
              setMode("build");
              newChat();
            }}
            className={cn(
              "mt-1 flex h-11 w-full items-center gap-2 rounded-lg px-3 text-sm text-mist hover:bg-raised hover:text-ink",
              collapsed && "justify-center px-0",
            )}
          >
            <AppWindow className="size-4" />
            {!collapsed && "Build a website"}
          </button>
          <button
            type="button"
            onClick={() => setView("crew")}
            className={cn(
              "mt-1 flex h-11 w-full items-center gap-2 rounded-lg px-3 text-sm text-mist hover:bg-raised hover:text-ink",
              collapsed && "justify-center px-0",
            )}
          >
            <Users className="size-4" />
            {!collapsed && "Group crew"}
          </button>
          <button
            type="button"
            onClick={() => setView("group")}
            className={cn(
              "mt-1 flex h-11 w-full items-center gap-2 rounded-lg px-3 text-sm hover:bg-raised hover:text-ink",
              view === "group" ? "bg-raised text-ink" : "text-mist",
              collapsed && "justify-center px-0",
            )}
          >
            <MessagesSquare className="size-4" />
            {!collapsed && "Group bots"}
          </button>
          <button
            type="button"
            onClick={() => setCommandOpen(true)}
            className={cn(
              "mt-1 flex h-11 w-full items-center gap-2 rounded-lg px-3 text-sm text-mist hover:bg-raised hover:text-ink",
              collapsed && "justify-center px-0",
            )}
          >
            <Search className="size-4" />
            {!collapsed && (
              <>
                <span className="flex-1 text-left">Search</span>
                <kbd className="rounded bg-void px-1.5 py-0.5 font-mono text-[10px] text-dim">⌘K</kbd>
              </>
            )}
          </button>
        </div>

        <nav className="custom-scroll mt-3 min-h-0 flex-1 overflow-y-auto px-2 pb-3">
          <div className="space-y-0.5">
            {NAV.map((item) => {
              const Icon = item.icon;
              const selected = view === item.id;
              return (
                <button
                  key={item.label}
                  type="button"
                  title={item.label}
                  onClick={() => setView(item.id)}
                  className={cn(
                    "flex h-11 w-full items-center gap-2.5 rounded-lg px-2.5 text-sm",
                    selected ? "bg-raised text-ink" : "text-mist hover:bg-raised hover:text-ink",
                    collapsed && "justify-center px-0",
                  )}
                >
                  <Icon className="size-4 shrink-0" />
                  {!collapsed && <span className="truncate">{item.label}</span>}
                </button>
              );
            })}
          </div>

          {!collapsed && (
            <div className="mt-5">
              <div className="px-2.5 pb-1.5 text-xs text-dim">Chats</div>
              <div className="space-y-0.5">
                {conversations.slice(0, 12).map((c) => (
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
                      className="block w-full truncate px-2.5 py-2 pr-8 text-left text-sm"
                    >
                      {c.title}
                    </button>
                    <button
                      type="button"
                      className="absolute top-1 right-1 hidden size-7 items-center justify-center rounded-md text-mist hover:text-danger group-hover:flex"
                      aria-label={`Delete ${c.title}`}
                      onClick={() => deleteConversation(c.id)}
                    >
                      <Trash2 className="size-3.5" />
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
              "mb-1 flex h-10 w-full items-center gap-2 rounded-lg px-2.5 text-sm text-mist hover:bg-raised hover:text-ink",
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
