import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUp,
  AtSign,
  Bot,
  FileCode2,
  FolderGit2,
  Image as ImageIcon,
  Paperclip,
  ShieldCheck,
  Slash,
  Square,
  X,
} from "lucide-react";
import { toast } from "sonner";
import type { ChatAttachmentPayload } from "@/lib/ai-client";
import { useIdeStore } from "@/lib/ide-store";
import { usePreferencesStore } from "@/lib/preferences-store";
import { useTYC } from "@/lib/store";
import { cn } from "@/lib/utils";
import { SPECIALIZED_AGENTS } from "@/modules/agents/catalog";
import type { IdeChatMode } from "@/modules/settings/user-settings.server";
import { ModelPicker } from "../ModelPicker";

const CHAT_MODES: { id: IdeChatMode; label: string; desc: string }[] = [
  { id: "agent", label: "Agent", desc: "Scan entire workspace, edit files on disk & run checks" },
  { id: "ask", label: "Ask", desc: "Read folder & explain architecture without editing files" },
  { id: "plan", label: "Plan", desc: "Inspect codebase & draft implementation plan only" },
  { id: "build", label: "Build", desc: "Implement features directly across project files" },
  { id: "debug", label: "Debug", desc: "Search workspace, diagnose bugs & patch files directly" },
  { id: "review", label: "Review", desc: "Security, auth & correctness audit with minimal fixes" },
];

const SLASH_COMMANDS: {
  cmd: string;
  label: string;
  desc: string;
  mode?: IdeChatMode;
  action?: "test" | "deploy" | "clear";
}[] = [
  { cmd: "/plan", label: "/plan", desc: "Switch to Plan mode & outline architecture", mode: "plan" },
  { cmd: "/build", label: "/build", desc: "Switch to Build mode to implement code", mode: "build" },
  { cmd: "/debug", label: "/debug", desc: "Switch to Debug mode & diagnose errors", mode: "debug" },
  { cmd: "/review", label: "/review", desc: "Audit security, auth & edge cases", mode: "review" },
  { cmd: "/explain", label: "/explain", desc: "Switch to Ask mode & explain selected code", mode: "ask" },
  { cmd: "/refactor", label: "/refactor", desc: "Switch to Build mode & refactor cleanly", mode: "build" },
  { cmd: "/test", label: "/test", desc: "Run workspace typecheck via restricted runner", action: "test" },
  { cmd: "/deploy", label: "/deploy", desc: "Open Cloudflare & Supabase Deployment Center", action: "deploy" },
  { cmd: "/clear", label: "/clear", desc: "Start a fresh chat thread", action: "clear" },
];

const MAX_TEXT_FILE_BYTES = 100 * 1024;
const MAX_IMAGE_FILE_BYTES = 2 * 1024 * 1024;
const ALLOWED_TEXT_EXT = /\.(?:ts|tsx|js|jsx|mjs|cjs|json|md|css|html|sql|txt|yaml|yml|toml)$/i;
const ALLOWED_IMG_MIME = /^image\/(?:png|jpeg|webp|gif)$/i;

export interface ComposerSubmitPayload {
  text: string;
  chatMode: IdeChatMode;
  agentId: string;
  attachments: ChatAttachmentPayload[];
}

export function NexusChatComposer({
  isStreaming,
  onSend,
  onStop,
  compact = false,
}: {
  isStreaming: boolean;
  onSend: (payload: ComposerSubmitPayload) => Promise<void> | void;
  onStop: () => void;
  compact?: boolean;
}) {
  const activeWorkspaceName = useIdeStore((s) => s.activeWorkspaceName);
  const routingMode = useIdeStore((s) => s.routingMode);
  const setRoutingMode = useIdeStore((s) => s.setRoutingMode);
  const tabs = useIdeStore((s) => s.tabs);
  const activeTabPath = useIdeStore((s) => s.activeTabPath);
  const tree = useIdeStore((s) => s.tree);
  const executeTerminalCommand = useIdeStore((s) => s.executeTerminalCommand);
  const setBottomTab = useIdeStore((s) => s.setBottomTab);

  const defaultMode = usePreferencesStore((s) => s.preferences.chatDefaultMode);
  const setView = useTYC((s) => s.setView);
  const newChat = useTYC((s) => s.newChat);

  const [text, setText] = useState("");
  const [chatMode, setChatMode] = useState<IdeChatMode>(defaultMode || "agent");

  useEffect(() => {
    if (defaultMode) {
      setChatMode(defaultMode);
    }
  }, [defaultMode]);
  const [agentId, setAgentId] = useState<string>("supervisor");
  const [includeActiveFile, setIncludeActiveFile] = useState(true);
  const [attachments, setAttachments] = useState<ChatAttachmentPayload[]>([]);
  const [dragging, setDragging] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const activeEditorTab = tabs.find((t) => t.path === activeTabPath) ?? null;

  // Adaptive multiline height expansion
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(Math.max(el.scrollHeight, compact ? 56 : 72), 200)}px`;
  }, [text, compact]);

  // Collect flat workspace paths for @file mentions
  const flatPaths = useMemo(() => {
    const out: string[] = [];
    const walk = (nodes: typeof tree) => {
      for (const n of nodes) {
        if (out.length >= 60) return;
        if (n.kind === "file") out.push(n.path);
        else if (n.children) walk(n.children);
      }
    };
    walk(tree);
    return out;
  }, [tree]);

  // Slash popup detection
  const slashQuery = useMemo(() => {
    const m = text.match(/^(\/[a-z]*)$/i);
    return m ? m[1].toLowerCase() : null;
  }, [text]);

  const matchingSlash = useMemo(() => {
    if (slashQuery === null) return [];
    return SLASH_COMMANDS.filter((c) => c.cmd.startsWith(slashQuery));
  }, [slashQuery]);

  // @ mention popup detection
  const mentionQuery = useMemo(() => {
    const m = text.match(/(?:^|\s)@([a-zA-Z0-9_./-]*)$/);
    return m ? m[1].toLowerCase() : null;
  }, [text]);

  const matchingMentions = useMemo(() => {
    if (mentionQuery === null) return [];
    const agentItems = SPECIALIZED_AGENTS.filter(
      (a) => a.id.includes(mentionQuery) || a.name.toLowerCase().includes(mentionQuery),
    )
      .slice(0, 4)
      .map((a) => ({ kind: "agent" as const, id: a.id, label: `@${a.id}`, detail: a.role }));

    const fileItems = flatPaths
      .filter((p) => p.toLowerCase().includes(mentionQuery))
      .slice(0, 5)
      .map((p) => ({ kind: "file" as const, id: p, label: `@${p}`, detail: "Workspace file" }));

    return [...agentItems, ...fileItems];
  }, [mentionQuery, flatPaths]);

  const validateAndAttachFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const next: ChatAttachmentPayload[] = [];
    for (const file of Array.from(fileList).slice(0, 4)) {
      if (ALLOWED_IMG_MIME.test(file.type)) {
        if (file.size > MAX_IMAGE_FILE_BYTES) {
          toast.error(`${file.name} exceeds the 2 MB image limit.`);
          continue;
        }
        next.push({ kind: "image", name: file.name, content: `Image (${Math.round(file.size / 1024)} KB)` });
      } else if (ALLOWED_TEXT_EXT.test(file.name) || file.type.startsWith("text/")) {
        if (file.size > MAX_TEXT_FILE_BYTES) {
          toast.error(`${file.name} exceeds the 100 KB text attachment limit.`);
          continue;
        }
        const content = await file.text().catch(() => "");
        next.push({ kind: "file", name: file.name, content: content.slice(0, 6000) });
      } else {
        toast.error(`Unsupported attachment type for "${file.name}".`);
      }
    }
    if (next.length > 0) {
      setAttachments((prev) => [...prev, ...next].slice(0, 6));
    }
  };

  const applySlashCommand = (item: (typeof SLASH_COMMANDS)[number]) => {
    if (item.action === "clear") {
      newChat();
      setText("");
      toast.success("Started fresh thread.");
      return;
    }
    if (item.action === "deploy") {
      setView("deployment");
      setText("");
      return;
    }
    if (item.action === "test") {
      setBottomTab("terminal");
      setText("");
      void executeTerminalCommand("npm run typecheck", false);
      return;
    }
    if (item.mode) {
      setChatMode(item.mode);
      setText("");
      textareaRef.current?.focus();
    }
  };

  const applyMention = (m: (typeof matchingMentions)[number]) => {
    const stripped = text.replace(/(?:^|\s)@[a-zA-Z0-9_./-]*$/, (full) => (full.startsWith(" ") ? " " : ""));
    if (m.kind === "agent") {
      setAgentId(m.id);
      setText(`${stripped}@${m.id} `.trimStart());
    } else {
      setText(`${stripped}@${m.id} `.trimStart());
      setAttachments((prev) =>
        prev.some((a) => a.name === m.id)
          ? prev
          : [...prev, { kind: "file" as const, name: m.id, content: `Loading workspace file ${m.id}...` }].slice(0, 6),
      );
      void fetch(`/api/ide-files?action=read&path=${encodeURIComponent(m.id)}`)
        .then(async (res) => {
          if (!res.ok) return null;
          const data = (await res.json()) as { ok?: boolean; file?: { content?: string } };
          return data.ok && typeof data.file?.content === "string" ? data.file.content : null;
        })
        .then((content) => {
          if (content === null) return;
          setAttachments((prev) =>
            prev.map((a) =>
              a.name === m.id ? { ...a, content: content.slice(0, 6000) } : a,
            ),
          );
        })
        .catch(() => {});
    }
    textareaRef.current?.focus();
  };

  const handleSubmit = async () => {
    if (isStreaming) return;
    const raw = text.trim();
    if (!raw) return;

    const exactSlash = SLASH_COMMANDS.find((c) => c.cmd === raw.toLowerCase());
    if (exactSlash) {
      applySlashCommand(exactSlash);
      return;
    }

    // Handle "/plan do something" prefix cleanly
    let sendMode = chatMode;
    let cleanText = raw;
    for (const c of SLASH_COMMANDS) {
      if (c.mode && raw.toLowerCase().startsWith(`${c.cmd} `)) {
        sendMode = c.mode;
        cleanText = raw.slice(c.cmd.length).trim();
        break;
      }
    }

    const combinedAttachments: ChatAttachmentPayload[] = [...attachments];
    if (includeActiveFile && activeEditorTab) {
      combinedAttachments.unshift({
        kind: "code",
        name: activeEditorTab.path,
        content: activeEditorTab.content.slice(0, 5000),
      });
    }

    setText("");
    setAttachments([]);
    await onSend({
      text: cleanText,
      chatMode: sendMode,
      agentId,
      attachments: combinedAttachments,
    });
  };

  return (
    <div className="relative space-y-1.5">
      {/* Slash Command Suggestion Menu */}
      {matchingSlash.length > 0 ? (
        <div
          role="listbox"
          aria-label="Slash commands"
          className="absolute right-0 bottom-full left-0 z-30 mb-1.5 overflow-hidden rounded-xl border border-line bg-panel shadow-xl"
        >
          <div className="flex items-center gap-1.5 border-b border-line px-3 py-1.5 font-mono text-[10px] text-dim uppercase">
            <Slash className="size-3 text-accent" />
            <span>Slash Commands</span>
          </div>
          <div className="max-h-48 overflow-y-auto p-1">
            {matchingSlash.map((item) => (
              <button
                key={item.cmd}
                type="button"
                onClick={() => applySlashCommand(item)}
                className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs hover:bg-raised"
              >
                <span className="font-mono font-medium text-accent">{item.cmd}</span>
                <span className="truncate text-[11px] text-mist">{item.desc}</span>
              </button>
            ))}
          </div>
        </div>
      ) : null}

      {/* @ Mention Suggestion Menu */}
      {matchingMentions.length > 0 ? (
        <div
          role="listbox"
          aria-label="Agent and file mentions"
          className="absolute right-0 bottom-full left-0 z-30 mb-1.5 overflow-hidden rounded-xl border border-line bg-panel shadow-xl"
        >
          <div className="flex items-center gap-1.5 border-b border-line px-3 py-1.5 font-mono text-[10px] text-dim uppercase">
            <AtSign className="size-3 text-accent" />
            <span>Agents & Workspace Files</span>
          </div>
          <div className="max-h-48 overflow-y-auto p-1">
            {matchingMentions.map((m) => (
              <button
                key={`${m.kind}-${m.id}`}
                type="button"
                onClick={() => applyMention(m)}
                className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs hover:bg-raised"
              >
                <span className="inline-flex items-center gap-1.5 truncate font-mono text-ink">
                  {m.kind === "agent" ? <Bot className="size-3 text-violet" /> : <FileCode2 className="size-3 text-accent" />}
                  <span className="truncate">{m.label}</span>
                </span>
                <span className="shrink-0 text-[10px] text-dim">{m.detail}</span>
              </button>
            ))}
          </div>
        </div>
      ) : null}

      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          void validateAndAttachFiles(e.dataTransfer.files);
        }}
        className={cn(
          "rounded-2xl border bg-void transition-all duration-150 focus-within:border-accent/60 focus-within:ring-2 focus-within:ring-accent/15",
          dragging ? "border-accent bg-accent/5" : "border-line",
        )}
      >
        {/* Composer Top Controls: Attach + Mode + Agent + Routing */}
        <div className="flex flex-wrap items-center gap-1 border-b border-line/70 px-2 py-1.5">
          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              void validateAndAttachFiles(e.target.files);
              e.target.value = "";
            }}
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            title="Attach workspace code, text file, or image"
            className="inline-flex h-6 items-center gap-1 rounded-md border border-line bg-panel px-1.5 text-[10px] text-mist hover:bg-raised hover:text-ink"
          >
            <Paperclip className="size-3" />
            <span>Attach</span>
          </button>

          <select
            aria-label="Chat mode"
            value={chatMode}
            onChange={(e) => setChatMode(e.target.value as IdeChatMode)}
            title={CHAT_MODES.find((m) => m.id === chatMode)?.desc}
            className="h-6 rounded-md border border-line bg-panel px-1.5 text-[10px] font-medium text-ink outline-none focus:border-accent"
          >
            {CHAT_MODES.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>

          <select
            aria-label="Specialized agent"
            value={agentId}
            onChange={(e) => setAgentId(e.target.value)}
            title="Select active specialized agent persona"
            className="h-6 max-w-28 truncate rounded-md border border-line bg-panel px-1.5 text-[10px] text-mist outline-none focus:border-accent"
          >
            {SPECIALIZED_AGENTS.map((a) => (
              <option key={a.id} value={a.id}>
                @{a.id}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => setRoutingMode(routingMode === "smart" ? "expert" : "smart")}
            title="Toggle Smart vs Expert routing"
            className="h-6 rounded-md border border-line bg-panel px-1.5 font-mono text-[10px] text-mist uppercase hover:text-ink"
          >
            {routingMode}
          </button>

          {!compact ? (
            <div className="ml-auto">
              <ModelPicker />
            </div>
          ) : null}
        </div>

        {/* Context & Attachment Chips */}
        {activeEditorTab || attachments.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5 px-2.5 pt-2">
            {activeEditorTab ? (
              <button
                type="button"
                onClick={() => setIncludeActiveFile((v) => !v)}
                className={cn(
                  "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10px] transition-colors",
                  includeActiveFile
                    ? "border-accent/40 bg-accent/10 text-ink"
                    : "border-line text-dim hover:text-mist",
                )}
              >
                <FileCode2 className="size-3 text-accent" />
                <span className="max-w-36 truncate">{activeEditorTab.name}</span>
                <span>{includeActiveFile ? "attached" : "excluded"}</span>
              </button>
            ) : null}

            {attachments.map((att) => (
              <span
                key={att.name}
                className="inline-flex items-center gap-1 rounded-full border border-violet/40 bg-violet/10 px-2 py-0.5 font-mono text-[10px] text-ink"
              >
                {att.kind === "image" ? <ImageIcon className="size-3 text-violet" /> : <Paperclip className="size-3 text-violet" />}
                <span className="max-w-32 truncate">{att.name}</span>
                <button
                  type="button"
                  aria-label={`Remove ${att.name}`}
                  onClick={() => setAttachments((prev) => prev.filter((x) => x.name !== att.name))}
                  className="text-mist hover:text-ink"
                >
                  <X className="size-2.5" />
                </button>
              </span>
            ))}
          </div>
        ) : null}

        {/* Adaptive Multiline Input */}
        <textarea
          ref={textareaRef}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void handleSubmit();
            }
          }}
          placeholder="Ask THRYVEXA to /plan, /build, /debug, or @mention files & agents… (Shift+Enter for newline)"
          className="custom-scroll w-full resize-none bg-transparent px-3 py-2.5 text-xs leading-relaxed text-ink outline-none placeholder:text-dim"
        />

        {/* Composer Footer: Project context, security mode, Send / Stop */}
        <div className="flex items-center justify-between gap-2 px-2.5 pb-2">
          <div className="flex min-w-0 items-center gap-2 font-mono text-[10px] text-dim">
            <span className="inline-flex min-w-0 items-center gap-1 truncate" title="Active project workspace">
              <FolderGit2 className="size-3 shrink-0 text-accent" />
              <span className="truncate">{activeWorkspaceName}</span>
            </span>
            <span className="hidden items-center gap-1 sm:inline-flex" title="All writes & deploys stay approval-gated">
              <ShieldCheck className="size-3 shrink-0 text-ok" />
              <span>Approval-gated</span>
            </span>
          </div>

          {isStreaming ? (
            <button
              type="button"
              onClick={onStop}
              className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg bg-danger/15 px-2.5 text-[11px] font-medium text-danger hover:bg-danger/25"
            >
              <Square className="size-3 fill-current" />
              Stop
            </button>
          ) : (
            <button
              type="button"
              disabled={!text.trim()}
              onClick={() => void handleSubmit()}
              aria-label="Send THRYVEXA prompt"
              className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg bg-accent px-2.5 text-[11px] font-medium text-accent-fg transition-transform active:scale-95 disabled:opacity-40"
            >
              <span>Send</span>
              <ArrowUp className="size-3.5" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
