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
  MessagesSquare,
  Rocket,
  Search,
  Settings,
  Sparkles,
  TestTube2,
  Users,
} from "lucide-react";
import { useEffect } from "react";
import { SPECIALISTS } from "@/lib/bots";
import { useIdeStore } from "@/lib/ide-store";
import { useTYC } from "@/lib/store";

export function CommandPalette() {
  const open = useTYC((s) => s.commandOpen);
  const setOpen = useTYC((s) => s.setCommandOpen);
  const newChat = useTYC((s) => s.newChat);
  const setView = useTYC((s) => s.setView);
  const setMode = useTYC((s) => s.setMode);
  const setSettingsOpen = useTYC((s) => s.setSettingsOpen);
  const setBot = useTYC((s) => s.setBot);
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
            <Item icon={Users} label="Open the crew" onSelect={() => { setView("crew"); setOpen(false); }} />
            <Item icon={MessagesSquare} label="Group bots chat" onSelect={() => { setView("group"); setOpen(false); }} />
            <Item icon={Bot} label="15 Autonomous Agents" onSelect={() => { setView("agents"); setOpen(false); }} />
            <Item icon={Cpu} label="Model Gateway & BYOK" onSelect={() => { setView("models"); setOpen(false); }} />
            <Item icon={GitBranch} label="Git & GitHub" onSelect={() => { setView("github"); setOpen(false); }} />
            <Item icon={TestTube2} label="Testing & Acceptance" onSelect={() => { setView("testing"); setOpen(false); }} />
            <Item icon={Rocket} label="Deployment Center" onSelect={() => { setView("deployment"); setOpen(false); }} />
            <Item icon={BarChart3} label="Usage Analytics" onSelect={() => { setView("analytics"); setOpen(false); }} />
            <Item icon={FolderKanban} label="Projects" onSelect={() => { setView("projects"); setOpen(false); }} />
            <Item icon={Sparkles} label="TYC Bots" onSelect={() => { setView("bots"); setOpen(false); }} />
            <Item icon={Sparkles} label="Sites" onSelect={() => { setView("sites"); setOpen(false); }} />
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
            heading="Bots"
            className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:text-dim"
          >
            {SPECIALISTS.map((bot) => (
              <Command.Item
                key={bot.id}
                value={`${bot.name} ${bot.role}`}
                onSelect={() => {
                  setBot(bot.id);
                  setView("bots");
                  setOpen(false);
                }}
                className="flex cursor-pointer items-center justify-between rounded-lg px-2 py-2 text-sm aria-selected:bg-raised"
              >
                <span>{bot.name}</span>
                <span className="text-xs text-mist">{bot.role}</span>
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
