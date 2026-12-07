import { create } from "zustand";
import { persist } from "zustand/middleware";
import { DEFAULT_MODEL_CATALOG } from "../modules/model-gateway/registry.ts";
import type { ModelDescriptor, RoutingMode } from "../modules/model-gateway/types.ts";
import type {
  AgentRunRecord,
  AgentRunSnapshot,
  ExecutionEventRecord,
  PersistedTaskRecord,
} from "../modules/orchestrator/runs.server.ts";
import type { VerificationBreakdown } from "../modules/orchestrator/types.ts";
import type { ChangeSetRecord } from "../modules/file-system/workspace-writer.server.ts";
import type { WorkspaceTreeNode, WorkspaceSearchMatch } from "../modules/file-system/workspace-reader.server.ts";
import type { BrowserQaReport } from "../modules/browser-tools/qa.server.ts";
import type { AutoRepairReport } from "../modules/orchestrator/repair-loop.server.ts";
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
      status?: string;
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
  activeRun: AgentRunRecord | null;
  runTasks: PersistedTaskRecord[];
  runEvents: ExecutionEventRecord[];
  runVerification: VerificationBreakdown | null;
  runsHistory: AgentRunRecord[];
  orchestrating: boolean;
  orchestrationError: string | null;
  changeSets: ChangeSetRecord[];
  savingFile: boolean;
  runnerExecuting: boolean;
  pendingApprovalCommand: string | null;
  diagnostics: IdeDiagnostic[];
  logs: IdeLogLine[];
  previewUrl: string;
  previewDevice: "desktop" | "tablet" | "mobile";
  browserQaReport: BrowserQaReport | null;
  browserQaRunning: boolean;
  browserQaError: string | null;
  repairReport: AutoRepairReport | null;
  repairRunning: boolean;
  repairError: string | null;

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
  runBrowserQaCheck: (target: { url?: string; srcDoc?: string }) => Promise<BrowserQaReport | null>;
  runAutoRepair: (command?: string, targetFile?: string) => Promise<AutoRepairReport | null>;
  appendLog: (line: Omit<IdeLogLine, "id" | "timestamp">) => void;
  clearLogs: (channel?: IdeLogLine["channel"]) => void;

  loadStatus: () => Promise<void>;
  testAndSaveByokKey: (rawKey: string) => Promise<boolean>;
  clearByokKey: () => Promise<void>;
  syncOpenRouterModels: () => Promise<void>;
  loadTree: () => Promise<void>;
  searchFiles: (query: string) => Promise<void>;
  syncWorkspaceAfterAgent: (changedFiles: Array<{ path: string; op: string }>) => Promise<void>;
  openFile: (path: string, line?: number, column?: number) => Promise<void>;
  updateTabContent: (path: string, content: string) => void;
  revertTab: (path: string) => void;
  closeTab: (path: string) => void;
  saveFileToDisk: (path: string) => Promise<{ ok: boolean; error?: string }>;
  createWorkspaceFile: (path: string, content?: string) => Promise<{ ok: boolean; error?: string }>;
  createWorkspaceFolder: (path: string) => Promise<{ ok: boolean; error?: string }>;
  renameWorkspaceFile: (fromPath: string, toPath: string) => Promise<{ ok: boolean; error?: string }>;
  deleteWorkspaceFile: (path: string) => Promise<{ ok: boolean; error?: string }>;
  loadChangeSets: () => Promise<void>;
  rollbackChange: (changeSetId: string) => Promise<{ ok: boolean; error?: string }>;
  executeTerminalCommand: (command: string, approved?: boolean) => Promise<{ ok: boolean; requiresApproval?: boolean }>;
  clearPendingApprovalCommand: () => void;
  loadRuns: () => Promise<void>;
  selectRun: (runId: string) => Promise<void>;
  launchAutonomousRun: (instruction: string, preferredModelId?: string) => Promise<void>;
  decideRunApproval: (runId: string, taskId: string, approve: boolean) => Promise<void>;
  cancelAutonomousRun: (runId: string) => Promise<void>;
}

const DEFAULT_LOGS: IdeLogLine[] = [
  {
    id: "log_boot",
    channel: "output",
    level: "info",
    text: "THRYVEXA workspace engine initialized. File Explorer enforces path-guarded workspace containment.",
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
      activeRun: null,
      runTasks: [],
      runEvents: [],
      runVerification: null,
      runsHistory: [],
      orchestrating: false,
      orchestrationError: null,
      changeSets: [],
      savingFile: false,
      runnerExecuting: false,
      pendingApprovalCommand: null,
      diagnostics: [],
      logs: DEFAULT_LOGS,
      previewUrl: "",
      previewDevice: "desktop",
      browserQaReport: null,
      browserQaRunning: false,
      browserQaError: null,
      repairReport: null,
      repairRunning: false,
      repairError: null,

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
            activeWorkspaceName: data.rootName || get().activeWorkspaceName,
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

      syncWorkspaceAfterAgent: async (changedFiles) => {
        if (!Array.isArray(changedFiles) || changedFiles.length === 0) return;
        const deletedSet = new Set(changedFiles.filter((f) => f.op === "delete").map((f) => f.path));
        const modifiedList = changedFiles.filter((f) => f.op !== "delete");

        // Close deleted tabs
        if (deletedSet.size > 0) {
          const remaining = get().tabs.filter((t) => !deletedSet.has(t.path));
          const activeNext =
            get().activeTabPath && deletedSet.has(get().activeTabPath!)
              ? (remaining[remaining.length - 1]?.path ?? null)
              : get().activeTabPath;
          set({ tabs: remaining, activeTabPath: activeNext });
        }

        // Refresh already-open modified tabs cleanly from disk
        const currentTabs = get().tabs;
        for (const item of modifiedList) {
          const existing = currentTabs.find((t) => t.path === item.path);
          if (existing) {
            try {
              const res = await fetch(`/api/ide-files?action=read&path=${encodeURIComponent(item.path)}`);
              const data = (await res.json()) as {
                ok?: boolean;
                file?: { language: string; content: string; sha256: string };
              };
              if (res.ok && data.ok && data.file) {
                const refreshed = data.file;
                set({
                  tabs: get().tabs.map((t) =>
                    t.path === item.path
                      ? {
                          ...t,
                          language: refreshed.language,
                          originalContent: refreshed.content,
                          content: refreshed.content,
                          sha256: refreshed.sha256,
                          dirty: false,
                          loading: false,
                          error: undefined,
                        }
                      : t,
                  ),
                });
              }
            } catch {
              /* ignore transient reload error */
            }
          }
        }

        // Refresh explorer tree & git status, then open the primary edited/created file if few tabs are open
        await Promise.all([get().loadTree(), get().loadStatus(), get().loadChangeSets()]);
        const primary = modifiedList[0];
        if (primary && !get().tabs.some((t) => t.path === primary.path) && get().tabs.length < 8) {
          await get().openFile(primary.path);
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

      saveFileToDisk: async (path) => {
        const tab = get().tabs.find((t) => t.path === path);
        if (!tab) return { ok: false, error: "Buffer not found." };
        set({ savingFile: true });
        try {
          const res = await fetch("/api/ide-files", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              action: "write",
              path: tab.path,
              content: tab.content,
              expectedSha256: tab.sha256 || undefined,
            }),
          });
          const data = (await res.json()) as {
            ok?: boolean;
            error?: string;
            file?: { sha256: string; content: string; language: string };
            changeSet?: ChangeSetRecord;
          };
          get().appendLog({
            channel: "output",
            level: res.ok ? "info" : "error",
            text: res.ok
              ? `Saved ${tab.path} atomically (sha256:${data.file?.sha256.slice(0, 10)})`
              : `Save failed for ${tab.path}: ${data.error || res.status}`,
          });
          if (!res.ok || !data.ok || !data.file) {
            set({ savingFile: false });
            return { ok: false, error: data.error || "Unable to save file." };
          }
          set({
            savingFile: false,
            tabs: get().tabs.map((t) =>
              t.path === path
                ? {
                    ...t,
                    originalContent: data.file!.content,
                    content: data.file!.content,
                    sha256: data.file!.sha256,
                    dirty: false,
                  }
                : t,
            ),
            changeSets: data.changeSet ? [data.changeSet, ...get().changeSets.slice(0, 39)] : get().changeSets,
          });
          return { ok: true };
        } catch (err) {
          set({ savingFile: false });
          return { ok: false, error: err instanceof Error ? err.message : "Save request failed." };
        }
      },

      createWorkspaceFile: async (path, content = "") => {
        const clean = path.trim();
        if (!clean) return { ok: false, error: "File path is required." };
        try {
          const res = await fetch("/api/ide-files", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ action: "create", path: clean, content }),
          });
          const data = (await res.json()) as {
            ok?: boolean;
            error?: string;
            file?: { path: string };
            changeSet?: ChangeSetRecord;
          };
          if (!res.ok || !data.ok || !data.file) {
            return { ok: false, error: data.error || "Failed to create file." };
          }
          if (data.changeSet) {
            set({ changeSets: [data.changeSet, ...get().changeSets.slice(0, 39)] });
          }
          await get().loadTree();
          await get().openFile(data.file.path);
          return { ok: true };
        } catch (err) {
          return { ok: false, error: err instanceof Error ? err.message : "Create file failed." };
        }
      },

      createWorkspaceFolder: async (path) => {
        const clean = path.trim();
        if (!clean) return { ok: false, error: "Folder path is required." };
        try {
          const res = await fetch("/api/ide-files", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ action: "mkdir", path: clean }),
          });
          const data = (await res.json()) as { ok?: boolean; error?: string };
          if (!res.ok || !data.ok) {
            return { ok: false, error: data.error || "Failed to create folder." };
          }
          await get().loadTree();
          return { ok: true };
        } catch (err) {
          return { ok: false, error: err instanceof Error ? err.message : "Create folder failed." };
        }
      },

      renameWorkspaceFile: async (fromPath, toPath) => {
        const cleanFrom = fromPath.trim();
        const cleanTo = toPath.trim();
        if (!cleanFrom || !cleanTo) return { ok: false, error: "Source and target paths are required." };
        try {
          const res = await fetch("/api/ide-files", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ action: "rename", fromPath: cleanFrom, toPath: cleanTo }),
          });
          const data = (await res.json()) as { ok?: boolean; error?: string; changeSet?: ChangeSetRecord };
          if (!res.ok || !data.ok) {
            return { ok: false, error: data.error || "Failed to rename path." };
          }
          const nextTabs = get().tabs.map((t) =>
            t.path === cleanFrom
              ? { ...t, path: cleanTo, name: cleanTo.split("/").pop() || cleanTo }
              : t,
          );
          set({
            tabs: nextTabs,
            activeTabPath: get().activeTabPath === cleanFrom ? cleanTo : get().activeTabPath,
            changeSets: data.changeSet ? [data.changeSet, ...get().changeSets.slice(0, 39)] : get().changeSets,
          });
          await Promise.all([get().loadTree(), get().loadStatus()]);
          return { ok: true };
        } catch (err) {
          return { ok: false, error: err instanceof Error ? err.message : "Rename request failed." };
        }
      },

      deleteWorkspaceFile: async (path) => {
        const clean = path.trim();
        if (!clean) return { ok: false, error: "Path is required." };
        try {
          const res = await fetch("/api/ide-files", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ action: "delete", path: clean }),
          });
          const data = (await res.json()) as { ok?: boolean; error?: string; changeSet?: ChangeSetRecord };
          if (!res.ok || !data.ok) {
            return { ok: false, error: data.error || "Failed to delete file." };
          }
          get().closeTab(clean);
          if (data.changeSet) {
            set({ changeSets: [data.changeSet, ...get().changeSets.slice(0, 39)] });
          }
          await Promise.all([get().loadTree(), get().loadStatus()]);
          return { ok: true };
        } catch (err) {
          return { ok: false, error: err instanceof Error ? err.message : "Delete request failed." };
        }
      },

      loadChangeSets: async () => {
        try {
          const res = await fetch("/api/ide-files?action=changes");
          if (!res.ok) return;
          const data = (await res.json()) as { ok?: boolean; changes?: ChangeSetRecord[] };
          if (data.ok && Array.isArray(data.changes)) {
            set({ changeSets: data.changes });
          }
        } catch {
          /* ignore */
        }
      },

      rollbackChange: async (changeSetId) => {
        try {
          const res = await fetch("/api/ide-files", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ action: "rollback", changeSetId }),
          });
          const data = (await res.json()) as { ok?: boolean; error?: string };
          if (!res.ok || !data.ok) {
            return { ok: false, error: data.error || "Rollback failed." };
          }
          set({
            changeSets: get().changeSets.map((c) =>
              c.id === changeSetId ? { ...c, status: "rolled_back" } : c,
            ),
          });
          await get().loadTree();
          const active = get().activeTabPath;
          if (active) {
            get().closeTab(active);
            await get().openFile(active);
          }
          return { ok: true };
        } catch (err) {
          return { ok: false, error: err instanceof Error ? err.message : "Rollback request failed." };
        }
      },

      clearPendingApprovalCommand: () => set({ pendingApprovalCommand: null }),

      executeTerminalCommand: async (rawCommand, approved = false) => {
        const command = rawCommand.trim();
        if (!command) return { ok: false };
        set({ runnerExecuting: true, pendingApprovalCommand: null });
        get().appendLog({ channel: "terminal", level: "info", text: `$ ${command}` });

        try {
          const res = await fetch("/api/runner", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ command, approved, stream: false }),
          });
          const data = (await res.json()) as {
            ok?: boolean;
            exitCode?: number | null;
            durationMs?: number;
            stdout?: string;
            stderr?: string;
            tier?: string;
            requiresApproval?: boolean;
            error?: string;
            diagnostics?: Array<{
              severity: "error" | "warning";
              file: string;
              line: number;
              column: number;
              message: string;
              source: string;
            }>;
          };

          if (res.status === 409 && data.requiresApproval) {
            set({ runnerExecuting: false, pendingApprovalCommand: command });
            get().appendLog({
              channel: "terminal",
              level: "warn",
              text: `[policy: approval_required] ${data.error || "Explicit consent needed before running."}`,
            });
            return { ok: false, requiresApproval: true };
          }

          if (!res.ok && res.status === 403) {
            get().appendLog({
              channel: "terminal",
              level: "error",
              text: `[policy: blocked] ${data.error || "Blocked by workspace execution policy."}`,
            });
            set({ runnerExecuting: false });
            return { ok: false };
          }

          if (res.status === 401) {
            get().appendLog({
              channel: "terminal",
              level: "warn",
              text: "Sign in via Account / Sign In to execute live workspace processes on the server runner.",
            });
            set({ runnerExecuting: false });
            return { ok: false };
          }

          const outText = [data.stdout, data.stderr].filter(Boolean).join("\n").trim();
          if (outText) {
            get().appendLog({
              channel: "terminal",
              level: data.ok ? "info" : "error",
              text: outText.slice(0, 6000),
            });
            if (/tsc|vite|lint|test/i.test(command)) {
              get().appendLog({
                channel: "build",
                level: data.ok ? "info" : "error",
                text: `${command} -> exit ${data.exitCode ?? "?"} (${data.durationMs ?? 0}ms)\n${outText.slice(0, 2000)}`,
              });
            }
          } else {
            get().appendLog({
              channel: "terminal",
              level: data.ok ? "info" : "error",
              text: `Process exited with code ${data.exitCode ?? 0} (${data.durationMs ?? 0}ms)`,
            });
          }

          if (Array.isArray(data.diagnostics)) {
            set({
              diagnostics: data.diagnostics.map((d) => ({ ...d, id: uid("diag") })),
            });
          }

          set({ runnerExecuting: false });
          return { ok: Boolean(data.ok) };
        } catch (err) {
          get().appendLog({
            channel: "terminal",
            level: "error",
            text: err instanceof Error ? err.message : "Runner execution failed.",
          });
          set({ runnerExecuting: false });
          return { ok: false };
        }
      },

      loadRuns: async () => {
        try {
          const res = await fetch("/api/orchestrator/runs");
          if (!res.ok) return;
          const data = (await res.json()) as { ok?: boolean; runs?: AgentRunRecord[] };
          if (data.ok && Array.isArray(data.runs)) {
            set({ runsHistory: data.runs });
          }
        } catch {
          /* ignore */
        }
      },

      selectRun: async (runId) => {
        try {
          const res = await fetch(`/api/orchestrator/runs/${encodeURIComponent(runId)}`);
          const data = (await res.json()) as { ok?: boolean; snapshot?: AgentRunSnapshot; error?: string };
          if (!res.ok || !data.ok || !data.snapshot) {
            set({ orchestrationError: data.error || "Unable to load run snapshot." });
            return;
          }
          set({
            activeRun: data.snapshot.run,
            runTasks: data.snapshot.tasks,
            runEvents: data.snapshot.events,
            runVerification: data.snapshot.verification,
            orchestrationError: null,
          });
        } catch (err) {
          set({ orchestrationError: err instanceof Error ? err.message : "Failed to load run." });
        }
      },

      launchAutonomousRun: async (instruction, preferredModelId) => {
        const clean = instruction.trim();
        if (!clean || get().orchestrating) return;
        const byok = getOpenRouterByokKey();
        const headers: Record<string, string> = {
          "content-type": "application/json",
          accept: "text/event-stream",
        };
        if (byok) headers["x-openrouter-key"] = byok;

        set({
          orchestrating: true,
          orchestrationError: null,
          intelligenceTab: "plan",
          rightTab: "intelligence",
        });

        try {
          const res = await fetch("/api/orchestrator/runs", {
            method: "POST",
            headers,
            body: JSON.stringify({
              instruction: clean,
              routingMode: get().routingMode,
              preferredModelId,
              activeFilePath: get().activeTabPath ?? undefined,
              stream: true,
              autoExecute: true,
            }),
          });

          if (!res.ok) {
            const errData = (await res.json().catch(() => ({}))) as { error?: string };
            set({
              orchestrating: false,
              orchestrationError: errData.error || `Orchestration error (${res.status}).`,
            });
            return;
          }

          const ctype = res.headers.get("content-type") ?? "";
          if (ctype.includes("application/json")) {
            const data = (await res.json()) as { snapshot?: AgentRunSnapshot };
            if (data.snapshot) {
              set({
                activeRun: data.snapshot.run,
                runTasks: data.snapshot.tasks,
                runEvents: data.snapshot.events,
                runVerification: data.snapshot.verification,
              });
            }
            set({ orchestrating: false });
            await get().loadRuns();
            return;
          }

          if (!res.body) {
            set({ orchestrating: false, orchestrationError: "Empty orchestration stream." });
            return;
          }

          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buf = "";

          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            buf += decoder.decode(value, { stream: true });
            const lines = buf.split("\n");
            buf = lines.pop() ?? "";
            for (const line of lines) {
              const trimmed = line.trim();
              if (!trimmed || !trimmed.startsWith("data:")) continue;
              const raw = trimmed.slice(5).trim();
              if (!raw) continue;
              try {
                const msg = JSON.parse(raw) as {
                  type?: string;
                  event?: ExecutionEventRecord;
                  snapshot?: AgentRunSnapshot;
                  detail?: string;
                };
                if (msg.snapshot) {
                  set({
                    activeRun: msg.snapshot.run,
                    runTasks: msg.snapshot.tasks,
                    runEvents: msg.snapshot.events,
                    runVerification: msg.snapshot.verification,
                  });
                } else if (msg.event) {
                  const ev = msg.event;
                  set({
                    runEvents: [...get().runEvents.filter((e) => e.id !== ev.id), ev],
                  });
                }
                if (msg.type === "run.failed" && msg.detail) {
                  set({ orchestrationError: msg.detail });
                }
              } catch {
                /* ignore malformed frame */
              }
            }
          }

          set({ orchestrating: false });
          await Promise.all([get().loadRuns(), get().loadTree(), get().loadStatus()]);
        } catch (err) {
          set({
            orchestrating: false,
            orchestrationError: err instanceof Error ? err.message : "Orchestration stream failed.",
          });
        }
      },

      decideRunApproval: async (runId, taskId, approve) => {
        const byok = getOpenRouterByokKey();
        const headers: Record<string, string> = { "content-type": "application/json" };
        if (byok) headers["x-openrouter-key"] = byok;
        set({ orchestrating: true, orchestrationError: null });
        try {
          const res = await fetch(`/api/orchestrator/runs/${encodeURIComponent(runId)}`, {
            method: "POST",
            headers,
            body: JSON.stringify({
              action: approve ? "approve_task" : "reject_task",
              taskId,
            }),
          });
          const data = (await res.json()) as { ok?: boolean; snapshot?: AgentRunSnapshot; error?: string };
          if (res.ok && data.ok && data.snapshot) {
            set({
              activeRun: data.snapshot.run,
              runTasks: data.snapshot.tasks,
              runEvents: data.snapshot.events,
              runVerification: data.snapshot.verification,
            });
            await get().loadRuns();
          } else {
            set({ orchestrationError: data.error || "Unable to submit approval decision." });
          }
        } catch (err) {
          set({ orchestrationError: err instanceof Error ? err.message : "Approval failed." });
        } finally {
          set({ orchestrating: false });
        }
      },

      cancelAutonomousRun: async (runId) => {
        try {
          const res = await fetch(`/api/orchestrator/runs/${encodeURIComponent(runId)}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ action: "cancel" }),
          });
          const data = (await res.json()) as { ok?: boolean; snapshot?: AgentRunSnapshot };
          if (res.ok && data.ok && data.snapshot) {
            set({
              activeRun: data.snapshot.run,
              runTasks: data.snapshot.tasks,
              runEvents: data.snapshot.events,
              runVerification: data.snapshot.verification,
              orchestrating: false,
            });
            await get().loadRuns();
          }
        } catch {
          /* ignore */
        }
      },

      runBrowserQaCheck: async (target) => {
        set({ browserQaRunning: true, browserQaError: null });
        get().appendLog({
          channel: "network",
          level: "info",
          text: `Running Playwright QA audit (${target.url ? target.url : "active HTML srcDoc"})...`,
        });
        try {
          const res = await fetch("/api/browser-qa", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              url: target.url?.trim() || undefined,
              srcDoc: !target.url?.trim() ? target.srcDoc : undefined,
              captureScreenshots: true,
              checkViewports: true,
            }),
          });
          const data = (await res.json()) as BrowserQaReport & { error?: string };
          if (!res.ok || !data.ok) {
            const msg = data.error || `Browser QA request failed (${res.status}).`;
            set({ browserQaRunning: false, browserQaError: msg });
            get().appendLog({ channel: "network", level: "error", text: msg });
            return null;
          }
          set({ browserQaRunning: false, browserQaReport: data, browserQaError: null });
          get().appendLog({
            channel: "network",
            level: data.passed ? "info" : "warn",
            text: data.summary,
          });
          return data;
        } catch (err) {
          const msg = err instanceof Error ? err.message : "Browser QA network failure.";
          set({ browserQaRunning: false, browserQaError: msg });
          get().appendLog({ channel: "network", level: "error", text: msg });
          return null;
        }
      },

      runAutoRepair: async (command = "npm run typecheck", targetFile) => {
        const byok = getOpenRouterByokKey();
        const headers: Record<string, string> = { "content-type": "application/json" };
        if (byok) headers["x-openrouter-key"] = byok;
        set({ repairRunning: true, repairError: null });
        get().appendLog({
          channel: "build",
          level: "info",
          text: `Debugger Agent auto-repair started for "${command}"...`,
        });
        try {
          const res = await fetch("/api/orchestrator/repair", {
            method: "POST",
            headers,
            body: JSON.stringify({
              command,
              targetFile: targetFile || get().activeTabPath || undefined,
              routingMode: get().routingMode,
            }),
          });
          const data = (await res.json()) as AutoRepairReport & { error?: string };
          if (!res.ok || !data.ok) {
            const msg = data.error || `Auto-repair failed (${res.status}).`;
            set({ repairRunning: false, repairError: msg });
            get().appendLog({ channel: "build", level: "error", text: msg });
            return null;
          }
          set({ repairRunning: false, repairReport: data, repairError: null });
          get().appendLog({
            channel: "build",
            level: data.repaired ? "info" : "warn",
            text: data.summary,
          });
          await get().loadChangeSets();
          const touched = new Set(data.iterations.map((i) => i.targetPath).filter(Boolean) as string[]);
          for (const tab of get().tabs) {
            if (touched.has(tab.path)) {
              await get().openFile(tab.path);
            }
          }
          return data;
        } catch (err) {
          const msg = err instanceof Error ? err.message : "Auto-repair network failure.";
          set({ repairRunning: false, repairError: msg });
          get().appendLog({ channel: "build", level: "error", text: msg });
          return null;
        }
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
