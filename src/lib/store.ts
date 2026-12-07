import { create } from "zustand";
import { persist } from "zustand/middleware";
import { findBot, isBotId, type BotId } from "./bots";
import { ALLOWED_MODEL_IDS, DEFAULT_MODEL } from "./models";
import { extractHtml, siteTitleFrom } from "./parse-site";
import { SEED_CONVERSATIONS, SEED_SITES } from "./sample-data";
import {
  APP_VIEWS,
  type AgentStepRecord,
  type AppView,
  type ChangedFileRecord,
  type Conversation,
  type Message,
  type Mode,
  type SavedSite,
  type ToolFlags,
} from "./types";
import { uid } from "./utils";

type TYCState = {
  view: AppView;
  mode: Mode;
  model: string;
  tools: ToolFlags;
  conversations: Conversation[];
  sites: SavedSite[];
  activeId: string | null;
  sidebarOpen: boolean;
  sidebarCollapsed: boolean;
  previewOpen: boolean;
  previewHtml: string | null;
  previewTitle: string;
  commandOpen: boolean;
  settingsOpen: boolean;
  settingsSection: string | null;
  activeBot: BotId;
  isThinking: boolean;
  thinkingPhase: string;
  thinkingStartedAt: number;
  tokensUsed: number;
  lastLatency: number | null;
  lastUsageSource: "provider" | "estimated" | null;
  setView: (view: AppView) => void;
  setMode: (mode: Mode) => void;
  setModel: (model: string) => void;
  toggleTool: (key: keyof ToolFlags) => void;
  setTool: (key: keyof ToolFlags, value: boolean) => void;
  setSidebarOpen: (open: boolean) => void;
  toggleSidebarCollapsed: () => void;
  setPreview: (html: string | null, title?: string) => void;
  setCommandOpen: (open: boolean) => void;
  setSettingsOpen: (open: boolean) => void;
  openSettingsSection: (section: string) => void;
  setBot: (botId: BotId) => void;
  newChat: () => void;
  selectConversation: (id: string) => void;
  deleteConversation: (id: string) => void;
  clearChats: () => void;
  activeConversation: () => Conversation | undefined;
  addUserMessage: (content: string) => { conversationId: string; assistantId: string };
  appendAssistant: (conversationId: string, assistantId: string, chunk: string) => void;
  appendReasoning: (conversationId: string, assistantId: string, chunk: string) => void;
  upsertAgentStep: (conversationId: string, assistantId: string, step: AgentStepRecord) => void;
  setChangedFiles: (conversationId: string, assistantId: string, files: ChangedFileRecord[]) => void;
  finishAssistant: (
    conversationId: string,
    assistantId: string,
    content?: string,
    meta?: {
      error?: string;
      errorCode?: string;
      provider?: string;
      model?: string;
      usage?: Message["usage"];
    },
  ) => void;
  setThinking: (value: boolean) => void;
  setThinkingPhase: (phase: string) => void;
  recordUsage: (tokens: number, latency: number, source?: "provider" | "estimated") => void;
  reactToMessage: (conversationId: string, messageId: string, reaction: "liked" | "disliked") => void;
  saveSite: (site: Omit<SavedSite, "id" | "createdAt"> & { id?: string }) => SavedSite;
  deleteSite: (id: string) => void;
  regenerate: () => { conversationId: string; userContent: string; assistantId: string } | null;
};

function titleFrom(content: string) {
  const t = content.replace(/\s+/g, " ").trim();
  return t.length > 42 ? `${t.slice(0, 42)}…` : t || "New conversation";
}

let userTouched = false;

function sanitizeConversations(conversations: Conversation[]) {
  return conversations.map((c) => ({
    ...c,
    messages: c.messages.map((m) => (m.streaming ? { ...m, streaming: false } : m)),
  }));
}

export const useTYC = create<TYCState>()(
  persist(
    (set, get) => ({
      view: "ide",
      mode: "agent",
      model: DEFAULT_MODEL,
      tools: { web: false, think: false, build: false },
      conversations: SEED_CONVERSATIONS,
      sites: SEED_SITES,
      activeId: null,
      sidebarOpen: false,
      sidebarCollapsed: false,
      previewOpen: false,
      previewHtml: null,
      previewTitle: "Preview",
      commandOpen: false,
      settingsOpen: false,
      settingsSection: null,
      activeBot: "core",
      isThinking: false,
      thinkingPhase: "Thinking",
      thinkingStartedAt: 0,
      tokensUsed: 0,
      lastLatency: null,
      lastUsageSource: null,
      setView: (view) => {
        userTouched = true;
        set({ view, sidebarOpen: false });
      },
      setMode: (mode) => {
        userTouched = true;
        const tools = { ...get().tools };
        if (mode === "think") tools.think = true;
        if (mode === "build") tools.build = true;
        if (mode === "chat") {
          tools.think = false;
          tools.build = false;
        }
        set({ mode, tools, view: "home" });
      },
      setModel: (model) => set({ model }),
      toggleTool: (key) => {
        userTouched = true;
        set({ tools: { ...get().tools, [key]: !get().tools[key] } });
      },
      setTool: (key, value) => set({ tools: { ...get().tools, [key]: value } }),
      setSidebarOpen: (sidebarOpen) => {
        userTouched = true;
        set({ sidebarOpen });
      },
      toggleSidebarCollapsed: () => set({ sidebarCollapsed: !get().sidebarCollapsed }),
      setPreview: (html, title) =>
        set({
          previewHtml: html,
          previewOpen: Boolean(html),
          previewTitle: title || "Preview",
        }),
      setCommandOpen: (commandOpen) => {
        userTouched = true;
        set({ commandOpen });
      },
      setSettingsOpen: (settingsOpen) => {
        userTouched = true;
        set({ settingsOpen, ...(settingsOpen ? {} : { settingsSection: null }) });
      },
      openSettingsSection: (section) => {
        userTouched = true;
        set({ settingsOpen: true, settingsSection: section });
      },
      setBot: (botId) => {
        userTouched = true;
        const bot = findBot(botId);
        const current = get().activeConversation();
        const tools = { ...get().tools };
        if (bot.tools.web !== undefined) tools.web = bot.tools.web;
        if (bot.tools.think !== undefined) tools.think = bot.tools.think;
        if (bot.tools.build !== undefined) tools.build = bot.tools.build;
        if (bot.id === "core") {
          tools.think = false;
          tools.build = false;
        }
        const resetThread = Boolean(
          current && current.messages.length > 0 && (current.botId ?? "core") !== bot.id,
        );
        set({
          activeBot: bot.id,
          mode: bot.mode,
          tools,
          view: get().view,
          ...(resetThread ? { activeId: null, isThinking: false } : {}),
        });
      },
      newChat: () => {
        userTouched = true;
        set({
          activeId: null,
          view: "home",
          isThinking: false,
          sidebarOpen: false,
        });
      },
      selectConversation: (id) => {
        userTouched = true;
        const convo = get().conversations.find((c) => c.id === id);
        const lastSite = [...(convo?.messages ?? [])].reverse().find((m) => m.siteHtml);
        set({
          activeId: id,
          view: "home",
          sidebarOpen: false,
          previewHtml: lastSite?.siteHtml ?? get().previewHtml,
          previewOpen: Boolean(lastSite?.siteHtml) || get().previewOpen,
          previewTitle: lastSite?.siteHtml
            ? siteTitleFrom(lastSite.siteHtml, convo?.title ?? "Preview")
            : get().previewTitle,
          activeBot: isBotId(convo?.botId) ? convo.botId : get().activeBot,
          mode: convo?.mode ?? get().mode,
        });
      },
      deleteConversation: (id) => {
        const conversations = get().conversations.filter((c) => c.id !== id);
        set({
          conversations,
          activeId: get().activeId === id ? null : get().activeId,
        });
      },
      clearChats: () => set({ conversations: [], activeId: null, isThinking: false }),
      activeConversation: () => get().conversations.find((c) => c.id === get().activeId),
      addUserMessage: (content) => {
        userTouched = true;
        const { activeId, conversations, mode } = get();
        const user: Message = {
          id: uid("u"),
          role: "user",
          content,
          createdAt: Date.now(),
        };
        const assistant: Message = {
          id: uid("a"),
          role: "assistant",
          content: "",
          createdAt: Date.now(),
          streaming: true,
          reasoning: "",
        };
        const phase = mode === "build" || get().tools.build ? "Analyzing the brief" : findBot(get().activeBot).phases[0];
        const botId = get().activeBot;
        if (!activeId) {
          const conversationId = uid("c");
          const convo: Conversation = {
            id: conversationId,
            title: titleFrom(content),
            preview: content,
            messages: [user, assistant],
            mode,
            botId,
            updatedAt: Date.now(),
          };
          set({
            conversations: [convo, ...conversations],
            activeId: conversationId,
            view: get().view === "ide" ? "ide" : "home",
            isThinking: true,
            thinkingStartedAt: Date.now(),
            thinkingPhase: phase,
          });
          return { conversationId, assistantId: assistant.id };
        }
        set({
          conversations: conversations.map((c) =>
            c.id === activeId
              ? {
                  ...c,
                  title: c.messages.length ? c.title : titleFrom(content),
                  preview: content,
                  messages: [...c.messages, user, assistant],
                  botId: c.botId ?? botId,
                  updatedAt: Date.now(),
                }
              : c,
          ),
          isThinking: true,
          thinkingStartedAt: Date.now(),
          thinkingPhase: phase,
        });
        return { conversationId: activeId, assistantId: assistant.id };
      },
      appendAssistant: (conversationId, assistantId, chunk) => {
        set({
          conversations: get().conversations.map((c) =>
            c.id !== conversationId
              ? c
              : {
                  ...c,
                  messages: c.messages.map((m) =>
                    m.id === assistantId ? { ...m, content: m.content + chunk } : m,
                  ),
                },
          ),
        });
      },
      appendReasoning: (conversationId, assistantId, chunk) => {
        set({
          conversations: get().conversations.map((c) =>
            c.id !== conversationId
              ? c
              : {
                  ...c,
                  messages: c.messages.map((m) =>
                    m.id === assistantId ? { ...m, reasoning: (m.reasoning ?? "") + chunk } : m,
                  ),
                },
          ),
        });
      },
      upsertAgentStep: (conversationId, assistantId, step) => {
        set({
          conversations: get().conversations.map((c) =>
            c.id !== conversationId
              ? c
              : {
                  ...c,
                  messages: c.messages.map((m) => {
                    if (m.id !== assistantId) return m;
                    const existing = m.agentSteps ?? [];
                    const idx = existing.findIndex((s) => s.id === step.id);
                    const nextSteps =
                      idx >= 0
                        ? existing.map((s, i) => (i === idx ? step : s))
                        : [...existing, step];
                    return { ...m, agentSteps: nextSteps };
                  }),
                },
          ),
        });
      },
      setChangedFiles: (conversationId, assistantId, files) => {
        set({
          conversations: get().conversations.map((c) =>
            c.id !== conversationId
              ? c
              : {
                  ...c,
                  messages: c.messages.map((m) =>
                    m.id === assistantId ? { ...m, changedFiles: files } : m,
                  ),
                },
          ),
        });
      },
      finishAssistant: (conversationId, assistantId, content, meta) => {
        const started = get().thinkingStartedAt;
        const reasoningMs = started && !meta?.error ? Date.now() - started : undefined;
        let capturedHtml: string | null = null;
        let capturedTitle = "Preview";
        let lastUser = "";
        set({
          isThinking: false,
          conversations: get().conversations.map((c) => {
            if (c.id !== conversationId) return c;
            lastUser = [...c.messages].reverse().find((m) => m.role === "user")?.content ?? "";
            const fallbackPreview = meta?.error ? meta.error.slice(0, 80) : "";
            return {
              ...c,
              updatedAt: Date.now(),
              preview: (content ?? c.messages.find((m) => m.id === assistantId)?.content ?? fallbackPreview)
                .replace(/\s+/g, " ")
                .slice(0, 80),
              messages: c.messages.map((m) => {
                if (m.id !== assistantId) return m;
                const text = content ?? m.content;
                const siteHtml = !meta?.error ? extractHtml(text) ?? undefined : undefined;
                if (siteHtml) {
                  capturedHtml = siteHtml;
                  capturedTitle = siteTitleFrom(siteHtml, lastUser || c.title);
                }
                return {
                  ...m,
                  streaming: false,
                  content: text,
                  reasoningMs: m.reasoning && !meta?.error ? reasoningMs : m.reasoningMs,
                  siteHtml,
                  error: meta?.error,
                  errorCode: meta?.errorCode,
                  provider: meta?.provider,
                  model: meta?.model,
                  usage: meta?.usage,
                };
              }),
            };
          }),
        });
        if (capturedHtml) {
          const site = get().saveSite({
            title: capturedTitle,
            html: capturedHtml,
            prompt: lastUser,
            conversationId,
          });
          set({
            previewHtml: capturedHtml,
            previewOpen: true,
            previewTitle: site.title,
          });
        }
      },
      setThinking: (isThinking) =>
        set({ isThinking, thinkingStartedAt: isThinking ? Date.now() : get().thinkingStartedAt }),
      setThinkingPhase: (thinkingPhase) => set({ thinkingPhase }),
      recordUsage: (tokens, latency, source = "estimated") =>
        set({
          tokensUsed: get().tokensUsed + Math.max(0, tokens),
          lastLatency: Number.isFinite(latency) && latency >= 0 ? latency : get().lastLatency,
          lastUsageSource: source,
        }),
      reactToMessage: (conversationId, messageId, reaction) => {
        set({
          conversations: get().conversations.map((c) =>
            c.id !== conversationId
              ? c
              : {
                  ...c,
                  messages: c.messages.map((m) =>
                    m.id !== messageId
                      ? m
                      : {
                          ...m,
                          liked: reaction === "liked" ? !m.liked : false,
                          disliked: reaction === "disliked" ? !m.disliked : false,
                        },
                  ),
                },
          ),
        });
      },
      saveSite: (site) => {
        const existing = site.id ? get().sites.find((s) => s.id === site.id) : undefined;
        if (existing) {
          const next = { ...existing, ...site, id: existing.id };
          set({ sites: get().sites.map((s) => (s.id === existing.id ? next : s)) });
          return next;
        }
        const created: SavedSite = {
          id: uid("s"),
          title: site.title,
          html: site.html,
          prompt: site.prompt,
          conversationId: site.conversationId,
          createdAt: Date.now(),
        };
        set({ sites: [created, ...get().sites] });
        return created;
      },
      deleteSite: (id) => set({ sites: get().sites.filter((s) => s.id !== id) }),
      regenerate: () => {
        const convo = get().activeConversation();
        if (!convo) return null;
        const lastUser = [...convo.messages].reverse().find((m) => m.role === "user");
        if (!lastUser) return null;
        const assistant: Message = {
          id: uid("a"),
          role: "assistant",
          content: "",
          createdAt: Date.now(),
          streaming: true,
          reasoning: "",
        };
        set({
          isThinking: true,
          thinkingStartedAt: Date.now(),
          thinkingPhase: "Rethinking",
          conversations: get().conversations.map((c) =>
            c.id !== convo.id
              ? c
              : {
                  ...c,
                  messages: [
                    ...c.messages.filter((m) => !(m.role === "assistant" && m.id === c.messages.at(-1)?.id)),
                    assistant,
                  ],
                  updatedAt: Date.now(),
                },
          ),
        });
        return { conversationId: convo.id, userContent: lastUser.content, assistantId: assistant.id };
      },
    }),
    {
      name: "tyc-ai-v7",
      skipHydration: true,
      merge: (persisted, current) => {
        const live = current as TYCState;
        if (userTouched) return live;
        const stored = (persisted ?? {}) as Partial<TYCState>;
        const model = stored.model && ALLOWED_MODEL_IDS.has(stored.model) ? stored.model : live.model;
        const rawConvos = (stored.conversations ?? live.conversations)
          .filter((c) => c && c.id !== "c_site" && c.id !== "c_startup" && c.id !== "c_python");
        const rawSites = (stored.sites ?? live.sites)
          .filter((s) => s && s.id !== "s_aether");
        return {
          ...live,
          ...stored,
          model,
          activeBot: isBotId(stored.activeBot) ? stored.activeBot : live.activeBot,
          conversations: sanitizeConversations(rawConvos),
          sites: rawSites,
          isThinking: false,
          commandOpen: false,
          settingsOpen: false,
          sidebarOpen: false,
          previewOpen: false,
        };
      },
      partialize: (s) => ({
        conversations: s.conversations,
        sites: s.sites,
        activeId: s.activeId,
        mode: s.mode,
        model: s.model,
        tools: s.tools,
        activeBot: s.activeBot,
        sidebarCollapsed: s.sidebarCollapsed,
      }),
      onRehydrateStorage: () => (state) => {
        if (!state || userTouched) return;
        state.isThinking = false;
        state.conversations = sanitizeConversations(
          (state.conversations ?? []).filter((c) => c && c.id !== "c_site" && c.id !== "c_startup" && c.id !== "c_python"),
        );
        state.sites = (state.sites ?? []).filter((s) => s && s.id !== "s_aether");
        if (!isBotId(state.activeBot)) state.activeBot = "core";
        if (!APP_VIEWS.includes(state.view)) {
          state.view = "ide";
        }
        if (state.model && !ALLOWED_MODEL_IDS.has(state.model)) {
          state.model = DEFAULT_MODEL;
        }
      },
    },
  ),
);
