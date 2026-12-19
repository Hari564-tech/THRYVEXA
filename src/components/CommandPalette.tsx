import { Command } from "cmdk";
import {
  AppWindow,
  BarChart3,
  Bot,
  Code2,
  Cpu,
  FolderKanban,
  GitBranch,
  MessageSquarePlus,
  Rocket,
  Search,
  Server,
  Settings,
  TestTube2,
  Wrench,
} from "lucide-react";
import { useEffect } from "react";
import { SPECIALIZED_AGENTS } from "@/modules/agents/catalog";
import { useIdeStore } from "@/lib/ide-store";
import { useTYC } from "@/lib/store";

export function CommandPalette() {
  const open = useTYC((s) => s.commandOpen);
  const setOpen = useTYC((s) => s.setCommandOpen);
  const newChat = useTYC((s) => s.newChat);
  const setView = useTYC((s) => s.setView);
  const setMode = useTYC((s) => s.setMode);
  const setSettingsOpen = useTYC((s) => s.setSettingsOpen);
  const setActiveAgent = useTYC((s) => s.setActiveAgent);
  const conversations = useTYC((s) => s.conversations);
  const selectConversation = useTYC((s) => s.selectConversation);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen(!useTYC.getState().commandOpen);
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "n") {
        e.preventDefault();
        newChat();
      }
      if ((e.metaKey || e.ctrlKey) && e.key === ",") {
        e.preventDefault();
        setSettingsOpen(true);
        setOpen(false);
      }
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [newChat, setOpen, setSettingsOpen]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 grid place-items-start bg-black/70 px-4 pt-[14vh]">
      <button type="button" className="absolute inset-0" aria-label="Close commands" onClick={() => setOpen(false)} />
      <Command className="relative z-10 mx-auto w-full max-w-lg overflow-hidden rounded-2xl border border-line bg-panel" loop>
        <div className="flex items-center gap-2 border-b border-line px-3">
          <Search className="size-4 text-mist" />
          <Command.Input
            autoFocus
            placeholder="Search"
            className="h-12 w-full bg-transparent text-sm outline-none placeholder:text-dim"
          />
        </div>
        <Command.List className="custom-scroll max-h-80 overflow-y-auto p-2">
          <Command.Empty className="px-3 py-6 text-center text-sm text-mist">No matches.</Command.Empty>
          <Command.Group
            heading="Commands"
            className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:text-dim"
          >
            <Item icon={Code2} label="Open IDE Workspace" onSelect={() => { setView("ide"); setOpen(false); }} />
            <Item icon={MessageSquarePlus} label="New chat" onSelect={() => { newChat(); setOpen(false); }} />
            <Item
              icon={AppWindow}
              label="Build a website"
              onSelect={() => {
                setMode("build");
                newChat();
                setOpen(false);
              }}
            />
            <Item icon={Bot} label="15 Autonomous Agents & Studio" onSelect={() => { setView("agents"); setOpen(false); }} />
            <Item icon={Server} label="MCP Servers Manager" onSelect={() => { setView("mcp"); setOpen(false); }} />
            <Item icon={Wrench} label="Skills Registry" onSelect={() => { setView("skills"); setOpen(false); }} />
            <Item icon={Cpu} label="Model Gateway & BYOK" onSelect={() => { setView("models"); setOpen(false); }} />
            <Item icon={GitBranch} label="Git & GitHub" onSelect={() => { setView("github"); setOpen(false); }} />
            <Item icon={TestTube2} label="Testing & Acceptance" onSelect={() => { setView("testing"); setOpen(false); }} />
            <Item icon={Rocket} label="Deployment Center" onSelect={() => { setView("deployment"); setOpen(false); }} />
            <Item icon={BarChart3} label="Usage Analytics" onSelect={() => { setView("analytics"); setOpen(false); }} />
            <Item icon={FolderKanban} label="Projects" onSelect={() => { setView("projects"); setOpen(false); }} />
            <Item icon={AppWindow} label="Sites" onSelect={() => { setView("sites"); setOpen(false); }} />
            <Item
              icon={Code2}
              label="Toggle Terminal / Bottom Panel"
              onSelect={() => {
                setView("ide");
                const cur = useIdeStore.getState();
                cur.setBottomPanelOpen(!cur.bottomPanelOpen);
                setOpen(false);
              }}
            />
            <Item icon={Settings} label="Settings" onSelect={() => { setSettingsOpen(true); setOpen(false); }} />
          </Command.Group>
          <Command.Group
            heading="Agents"
            className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:text-dim"
          >
            {SPECIALIZED_AGENTS.map((agent) => (
              <Command.Item
                key={agent.id}
                value={`${agent.name} ${agent.role}`}
                onSelect={() => {
                  setActiveAgent(agent.id);
                  setView("ide");
                  setOpen(false);
                }}
                className="flex cursor-pointer items-center justify-between rounded-lg px-2 py-2 text-sm aria-selected:bg-raised"
              >
                <span>{agent.name}</span>
                <span className="text-xs text-mist">{agent.role}</span>
              </Command.Item>
            ))}
          </Command.Group>
          <Command.Group
            heading="Chats"
            className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:text-dim"
          >
            {conversations.map((c) => (
              <Command.Item
                key={c.id}
                value={c.title}
                onSelect={() => {
                  selectConversation(c.id);
                  setOpen(false);
                }}
                className="flex cursor-pointer items-center rounded-lg px-2 py-2 text-sm aria-selected:bg-raised"
              >
                {c.title}
              </Command.Item>
            ))}
          </Command.Group>
        </Command.List>
      </Command>
    </div>
  );
}

function Item({
  icon: Icon,
  label,
  onSelect,
}: {
  icon: typeof Search;
  label: string;
  onSelect: () => void;
}) {
  return (
    <Command.Item
      value={label}
      onSelect={onSelect}
      className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-2 text-sm aria-selected:bg-raised"
    >
      <Icon className="size-4 text-mist" />
      {label}
    </Command.Item>
  );
}
