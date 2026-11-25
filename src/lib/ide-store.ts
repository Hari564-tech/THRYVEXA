import { create } from "zustand";
import { persist } from "zustand/middleware";
import { DEFAULT_MODEL_CATALOG } from "../modules/model-gateway/registry.ts";
import type { ModelDescriptor, RoutingMode } from "../modules/model-gateway/types.ts";
import type { WorkspaceTreeNode, WorkspaceSearchMatch } from "../modules/file-system/workspace-reader.server.ts";
import { uid } from "./utils.ts";

const BYOK_SESSION_KEY = "nexus-openrouter-byok-session";
let memoryByokKey: string | null = null;

export function getOpenRouterByokKey(): string | null {
  if (memoryByokKey) return memoryByokKey;
  if (typeof window === "undefined") return null;
  try {
    const v = window.sessionStorage.getItem(BYOK_SESSION_KEY)?.trim();
    if (v) {
      memoryByokKey = v;
      return v;
    }
  } catch {
    /* sessionStorage unavailable */
  }
  return null;
}

export function storeOpenRouterByokKey(rawKey: string | null): string | null {
  const clean = rawKey?.trim() || null;
  memoryByokKey = clean;
  if (typeof window !== "undefined") {
    try {
      if (clean) window.sessionStorage.setItem(BYOK_SESSION_KEY, clean);
      else window.sessionStorage.removeItem(BYOK_SESSION_KEY);
    } catch {
      /* sessionStorage unavailable */
    }
  }
  return clean;
}

function clientMaskKey(raw: string): string {
  const t = raw.trim();
  if (t.length <= 8) return "****";
  return `${t.slice(0, 6)}...${t.slice(-4)}`;
}

export type BottomTab = "terminal" | "output" | "problems" | "tests" | "build" | "network";
export type RightTab = "intelligence" | "preview";
export type IntelligenceSubTab = "chat" | "plan" | "activity" | "approvals" | "history";
export type ExplorerTab = "files" | "search";

export interface EditorTab {
  path: string;
  name: string;
  language: string;
  originalContent: string;
  content: string;
  sha256: string;
  dirty: boolean;
  loading?: boolean;
  error?: string;
}

export interface IdeDiagnostic {
  id: string;
  severity: "error" | "warning" | "info";
  file: string;
  line: number;
  column: number;
  message: string;
  source: string;
}

export interface IdeLogLine {
  id: string;
  channel: "terminal" | "output" | "build" | "network";
  level: "info" | "warn" | "error";
  text: string;
  timestamp: number;
}

export interface IdeStatusSnapshot {
  workspaceName: string;
  branch: string;
  headSha: string;
  dirtyCount: number;
  changedFiles: string[];
  database: string;
  hasSupabaseSql: boolean;
  hasDockerEnv: boolean;
  tokens: number;
  llm?: {
    ai: boolean;
    provider: string;
    model: string | null;
    cloud: string;
    note: string;
    providers: Array<{
      id: string;
      label: string;
      configured: boolean;
      active: boolean;
      required?: boolean;
      note: string;
    }>;
  };
  skills?: {
    grokSkills: string[];
    agentRules: string[];
  };
}

interface IdeState {
  // Persisted workspace layout preferences
  leftExplorerOpen: boolean;
  rightPanelOpen: boolean;
  bottomPanelOpen: boolean;
  explorerTab: ExplorerTab;
  rightTab: RightTab;
  intelligenceTab: IntelligenceSubTab;
  bottomTab: BottomTab;
  editorMode: "code" | "diff";
  routingMode: RoutingMode;
  workspaceScope: "local" | "cloud-preview";
  activeWorkspaceName: string;
  panelSizes: {
    explorer: number;
    center: number;
    intelligence: number;
    bottom: number;
  };
  mobilePane: "explorer" | "editor" | "bottom" | "intelligence" | "preview";

  // Non-persisted workspace runtime state
  tree: WorkspaceTreeNode[];
  treeLoading: boolean;
  treeError: string | null;
  searchQuery: string;
  searchResults: WorkspaceSearchMatch[];
  searchLoading: boolean;
  tabs: EditorTab[];
  activeTabPath: string | null;
  cursor: { line: number; column: number };
  revealTarget: { path: string; line: number; column: number; nonce: number } | null;
  ideStatus: IdeStatusSnapshot | null;
  byokKeyMasked: string | null;
  byokStatus: {
    ok: boolean;
    label?: string;
    isFreeTier?: boolean;
    limitRemainingUsd?: number | null;
    error?: string;
    testedAt: number;
  } | null;
  byokTesting: boolean;
  liveModels: ModelDescriptor[];
  liveModelsSynced: boolean;
  liveModelsLoading: boolean;
  diagnostics: IdeDiagnostic[];
  logs: IdeLogLine[];
  previewUrl: string;
  previewDevice: "desktop" | "tablet" | "mobile";

  setLeftExplorerOpen: (open: boolean) => void;
  setRightPanelOpen: (open: boolean) => void;
  setBottomPanelOpen: (open: boolean) => void;
  setExplorerTab: (tab: ExplorerTab) => void;
  setRightTab: (tab: RightTab) => void;
  setIntelligenceTab: (tab: IntelligenceSubTab) => void;
  setBottomTab: (tab: BottomTab) => void;
  setEditorMode: (mode: "code" | "diff") => void;
  setRoutingMode: (mode: RoutingMode) => void;
  setWorkspaceScope: (scope: "local" | "cloud-preview") => void;
  setActiveWorkspaceName: (name: string) => void;
  setPanelSizes: (patch: Partial<IdeState["panelSizes"]>) => void;
  setMobilePane: (pane: IdeState["mobilePane"]) => void;
  setCursor: (line: number, column: number) => void;
  setPreviewDevice: (device: "desktop" | "tablet" | "mobile") => void;
  setPreviewUrl: (url: string) => void;
  appendLog: (line: Omit<IdeLogLine, "id" | "timestamp">) => void;
  clearLogs: (channel?: IdeLogLine["channel"]) => void;

  loadStatus: () => Promise<void>;
  testAndSaveByokKey: (rawKey: string) => Promise<boolean>;
  clearByokKey: () => Promise<void>;
  syncOpenRouterModels: () => Promise<void>;
  loadTree: () => Promise<void>;
  searchFiles: (query: string) => Promise<void>;
  openFile: (path: string, line?: number, column?: number) => Promise<void>;
  updateTabContent: (path: string, content: string) => void;
  revertTab: (path: string) => void;
  closeTab: (path: string) => void;
}

const DEFAULT_LOGS: IdeLogLine[] = [
  {
    id: "log_boot",
    channel: "output",
    level: "info",
    text: "NEXUS IDE workspace shell initialized. File Explorer reads strictly within path-guarded workspace root.",
    timestamp: Date.now(),
  },
  {
    id: "log_build_ref",
    channel: "build",
    level: "info",
    text: "Run `npm run build` / `npm run typecheck` to populate latest compiler & Nitro bundle status (Runner binds in M8).",
    timestamp: Date.now(),
  },
];

export const useIdeStore = create<IdeState>()(
  persist(
    (set, get) => ({
      leftExplorerOpen: true,
      rightPanelOpen: true,
      bottomPanelOpen: true,
      explorerTab: "files",
      rightTab: "intelligence",
      intelligenceTab: "chat",
      bottomTab: "terminal",
      editorMode: "code",
      routingMode: "smart",
      workspaceScope: "local",
      activeWorkspaceName: "TYC OPUS OPENSOURCE",
      panelSizes: {
        explorer: 20,
        center: 52,
        intelligence: 28,
        bottom: 28,
      },
      mobilePane: "editor",

      tree: [],
      treeLoading: false,
      treeError: null,
      searchQuery: "",
      searchResults: [],
      searchLoading: false,
      tabs: [],
      activeTabPath: null,
      cursor: { line: 1, column: 1 },
      revealTarget: null,
      ideStatus: null,
      byokKeyMasked: getOpenRouterByokKey() ? clientMaskKey(getOpenRouterByokKey()!) : null,
      byokStatus: null,
      byokTesting: false,
      liveModels: [...DEFAULT_MODEL_CATALOG],
      liveModelsSynced: false,
      liveModelsLoading: false,
      diagnostics: [],
      logs: DEFAULT_LOGS,
      previewUrl: "",
      previewDevice: "desktop",

      setLeftExplorerOpen: (leftExplorerOpen) => set({ leftExplorerOpen }),
      setRightPanelOpen: (rightPanelOpen) => set({ rightPanelOpen }),
      setBottomPanelOpen: (bottomPanelOpen) => set({ bottomPanelOpen }),
      setExplorerTab: (explorerTab) => set({ explorerTab, leftExplorerOpen: true }),
      setRightTab: (rightTab) => set({ rightTab, rightPanelOpen: true }),
      setIntelligenceTab: (intelligenceTab) => set({ intelligenceTab, rightTab: "intelligence", rightPanelOpen: true }),
      setBottomTab: (bottomTab) => set({ bottomTab, bottomPanelOpen: true }),
      setEditorMode: (editorMode) => set({ editorMode }),
      setRoutingMode: (routingMode) => set({ routingMode }),
      setWorkspaceScope: (workspaceScope) => set({ workspaceScope }),
      setActiveWorkspaceName: (activeWorkspaceName) => set({ activeWorkspaceName }),
      setPanelSizes: (patch) => set({ panelSizes: { ...get().panelSizes, ...patch } }),
      setMobilePane: (mobilePane) => set({ mobilePane }),
      setCursor: (line, column) => set({ cursor: { line, column } }),
      setPreviewDevice: (previewDevice) => set({ previewDevice }),
      setPreviewUrl: (previewUrl) => set({ previewUrl }),

      appendLog: (entry) =>
        set({
          logs: [
            ...get().logs.slice(-199),
            { ...entry, id: uid("log"), timestamp: Date.now() },
          ],
        }),

      clearLogs: (channel) =>
        set({
          logs: channel ? get().logs.filter((l) => l.channel !== channel) : [],
        }),

      loadStatus: async () => {
        const started = performance.now();
        try {
          const byok = getOpenRouterByokKey();
          const res = await fetch("/api/ide-status", {
            headers: byok ? { "x-openrouter-key": byok } : undefined,
          });
          const elapsed = Math.round(performance.now() - started);
          get().appendLog({
            channel: "network",
            level: res.ok ? "info" : "error",
            text: `GET /api/ide-status -> ${res.status} (${elapsed}ms)`,
          });
          if (!res.ok) return;
          const data = (await res.json()) as IdeStatusSnapshot & { ok?: boolean };
          if (data.ok) {
            set({ ideStatus: data });
          }
        } catch (err) {
          get().appendLog({
            channel: "network",
            level: "error",
            text: `GET /api/ide-status failed: ${err instanceof Error ? err.message : "Network error"}`,
          });
        }
      },

      testAndSaveByokKey: async (rawKey) => {
        const clean = rawKey.trim();
        if (!clean) return false;
        set({ byokTesting: true });
        try {
          const res = await fetch("/api/gateway/openrouter", {
            method: "POST",
            headers: { "content-type": "application/json", "x-openrouter-key": clean },
            body: JSON.stringify({ action: "test_key", apiKey: clean }),
          });
          const data = (await res.json()) as {
            ok?: boolean;
            maskedKey?: string;
            label?: string;
            isFreeTier?: boolean;
            limitRemainingUsd?: number | null;
            error?: string;
          };
          if (!res.ok || !data.ok) {
            set({
              byokTesting: false,
              byokStatus: {
                ok: false,
                error: data.error || "Key validation failed.",
                testedAt: Date.now(),
              },
            });
            return false;
          }
          storeOpenRouterByokKey(clean);
          set({
            byokTesting: false,
            byokKeyMasked: data.maskedKey || clientMaskKey(clean),
            byokStatus: {
              ok: true,
              label: data.label,
              isFreeTier: data.isFreeTier,
              limitRemainingUsd: data.limitRemainingUsd,
              testedAt: Date.now(),
            },
          });
          await Promise.all([get().loadStatus(), get().syncOpenRouterModels()]);
          return true;
        } catch (err) {
          set({
            byokTesting: false,
            byokStatus: {
              ok: false,
              error: err instanceof Error ? err.message : "Failed to verify key.",
              testedAt: Date.now(),
            },
          });
          return false;
        }
      },

      clearByokKey: async () => {
        storeOpenRouterByokKey(null);
        set({ byokKeyMasked: null, byokStatus: null });
        await get().loadStatus();
      },

      syncOpenRouterModels: async () => {
        set({ liveModelsLoading: true });
        try {
          const byok = getOpenRouterByokKey();
          const res = await fetch("/api/gateway/openrouter?limit=120", {
            headers: byok ? { "x-openrouter-key": byok } : undefined,
          });
          const data = (await res.json()) as {
            ok?: boolean;
            models?: ModelDescriptor[];
            liveSynced?: boolean;
          };
          if (res.ok && data.ok && Array.isArray(data.models)) {
            set({
              liveModels: data.models,
              liveModelsSynced: Boolean(data.liveSynced),
              liveModelsLoading: false,
            });
            return;
          }
          set({ liveModelsLoading: false });
        } catch {
          set({ liveModelsLoading: false });
        }
      },

      loadTree: async () => {
        set({ treeLoading: true, treeError: null });
        const started = performance.now();
        try {
          const res = await fetch("/api/ide-files?action=tree");
          const elapsed = Math.round(performance.now() - started);
          const data = (await res.json()) as {
            ok?: boolean;
            nodes?: WorkspaceTreeNode[];
            error?: string;
            rootName?: string;
          };
          get().appendLog({
            channel: "network",
            level: res.ok ? "info" : "error",
            text: `GET /api/ide-files?action=tree -> ${res.status} (${elapsed}ms)`,
          });
          if (!res.ok || !data.ok) {
            set({ treeLoading: false, treeError: data.error || "Unable to load workspace tree." });
            return;
          }
          set({
            tree: data.nodes ?? [],
            treeLoading: false,
            treeError: null,
          });
        } catch (err) {
          set({
            treeLoading: false,
            treeError: err instanceof Error ? err.message : "Unable to load workspace files.",
          });
        }
      },

      searchFiles: async (query) => {
        set({ searchQuery: query });
        if (query.trim().length < 2) {
          set({ searchResults: [], searchLoading: false });
          return;
        }
        set({ searchLoading: true });
        try {
          const res = await fetch(`/api/ide-files?action=search&q=${encodeURIComponent(query.trim())}`);
          const data = (await res.json()) as { ok?: boolean; matches?: WorkspaceSearchMatch[] };
          set({
            searchResults: data.ok ? (data.matches ?? []) : [],
            searchLoading: false,
          });
        } catch {
          set({ searchResults: [], searchLoading: false });
        }
      },

      openFile: async (path, line, column) => {
        const cleanPath = path.trim();
        if (!cleanPath) return;
        const name = cleanPath.split("/").pop() ?? cleanPath;
        const existing = get().tabs.find((t) => t.path === cleanPath);
        if (existing) {
          set({
            activeTabPath: cleanPath,
            mobilePane: "editor",
            revealTarget:
              line !== undefined
                ? { path: cleanPath, line, column: column ?? 1, nonce: Date.now() }
                : get().revealTarget,
          });
          return;
        }

        const placeholder: EditorTab = {
          path: cleanPath,
          name,
          language: "plaintext",
          originalContent: "",
          content: "",
          sha256: "",
          dirty: false,
          loading: true,
        };
        set({
          tabs: [...get().tabs, placeholder],
          activeTabPath: cleanPath,
          mobilePane: "editor",
        });

        try {
          const started = performance.now();
          const res = await fetch(`/api/ide-files?action=read&path=${encodeURIComponent(cleanPath)}`);
          const elapsed = Math.round(performance.now() - started);
          const data = (await res.json()) as {
            ok?: boolean;
            error?: string;
            file?: {
              path: string;
              language: string;
              content: string;
              sha256: string;
            };
          };
          get().appendLog({
            channel: "network",
            level: res.ok ? "info" : "error",
            text: `GET /api/ide-files?action=read&path=${cleanPath} -> ${res.status} (${elapsed}ms)`,
          });
          if (!res.ok || !data.ok || !data.file) {
            set({
              tabs: get().tabs.map((t) =>
                t.path === cleanPath ? { ...t, loading: false, error: data.error || "Failed to read file." } : t,
              ),
            });
            return;
          }
          const loaded = data.file;
          set({
            tabs: get().tabs.map((t) =>
              t.path === cleanPath
                ? {
                    ...t,
                    language: loaded.language,
                    originalContent: loaded.content,
                    content: loaded.content,
                    sha256: loaded.sha256,
                    dirty: false,
                    loading: false,
                    error: undefined,
                  }
                : t,
            ),
            revealTarget:
              line !== undefined
                ? { path: cleanPath, line, column: column ?? 1, nonce: Date.now() }
                : null,
          });
        } catch (err) {
          set({
            tabs: get().tabs.map((t) =>
              t.path === cleanPath
                ? {
                    ...t,
                    loading: false,
                    error: err instanceof Error ? err.message : "Failed to read file.",
                  }
                : t,
            ),
          });
        }
      },

      updateTabContent: (path, content) =>
        set({
          tabs: get().tabs.map((t) =>
            t.path === path ? { ...t, content, dirty: content !== t.originalContent } : t,
          ),
        }),

      revertTab: (path) =>
        set({
          tabs: get().tabs.map((t) =>
            t.path === path ? { ...t, content: t.originalContent, dirty: false } : t,
          ),
        }),

      closeTab: (path) => {
        const tabs = get().tabs.filter((t) => t.path !== path);
        const active = get().activeTabPath === path ? (tabs.at(-1)?.path ?? null) : get().activeTabPath;
        set({ tabs, activeTabPath: active });
      },
    }),
    {
      name: "nexus-ide-layout-v1",
      skipHydration: true,
      partialize: (s) => ({
        leftExplorerOpen: s.leftExplorerOpen,
        rightPanelOpen: s.rightPanelOpen,
        bottomPanelOpen: s.bottomPanelOpen,
        explorerTab: s.explorerTab,
        rightTab: s.rightTab,
        intelligenceTab: s.intelligenceTab,
        bottomTab: s.bottomTab,
        editorMode: s.editorMode,
        routingMode: s.routingMode,
        workspaceScope: s.workspaceScope,
        activeWorkspaceName: s.activeWorkspaceName,
        panelSizes: s.panelSizes,
      }),
    },
  ),
);
