import { useEffect, useState } from "react";

export interface RecentDesktopWorkspace {
  path: string;
  name: string;
  lastOpenedAt: string;
}

export interface DesktopAppInfo {
  isDesktop: true;
  appName: string;
  version: string;
  platform: string;
  arch: string;
  packaged: boolean;
  userDataDir: string;
  logsDir: string;
  backendUrl: string;
  backendPid: number | null;
  activeWorkspacePath: string;
  recentWorkspaces: RecentDesktopWorkspace[];
  onboardingCompleted: boolean;
}

export interface DesktopUpdateStatus {
  state: "idle" | "checking" | "available" | "not-available" | "downloading" | "downloaded" | "error" | "unsupported";
  version?: string;
  percent?: number;
  message?: string;
  checkedAt?: string;
}

export interface DesktopVaultStatus {
  ok: boolean;
  backend: "os-keychain" | "local-keyfile";
  encryptionAvailable: boolean;
  initialized: boolean;
  keyPath: string;
}

export interface DesktopPreviewBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DesktopPreviewConsoleEntry {
  id: string;
  level: "verbose" | "info" | "warning" | "error";
  message: string;
  line: number;
  sourceId: string;
  timestamp: number;
}

export interface DesktopPreviewNetworkEntry {
  id: string;
  url: string;
  method: string;
  resourceType: string;
  statusCode: number;
  ok: boolean;
  error?: string;
  timestamp: number;
}

export interface DesktopTerminalSummary {
  id: string;
  title: string;
  cwd: string;
  shell: string;
  status: "running" | "exited";
  exitCode: number | null;
  createdAt: number;
}

export type DesktopMenuCommand =
  | { type: "open-folder" }
  | { type: "open-recent"; path: string }
  | { type: "open-settings" }
  | { type: "open-onboarding" }
  | { type: "new-terminal" }
  | { type: "toggle-sidebar" }
  | { type: "toggle-terminal" }
  | { type: "open-command-palette" }
  | { type: "check-updates" }
  | { type: "open-about" };

export interface NexusDesktopBridge {
  isDesktop: true;
  platform: string;
  getInfo: () => Promise<DesktopAppInfo>;
  openFolderDialog: (defaultPath?: string) => Promise<string | null>;
  openFileDialog: (defaultPath?: string) => Promise<string | null>;
  setActiveWorkspace: (folderPath: string) => Promise<{
    ok: boolean;
    activeWorkspacePath: string;
    recentWorkspaces: RecentDesktopWorkspace[];
    error?: string;
  }>;
  removeRecentWorkspace: (folderPath: string) => Promise<RecentDesktopWorkspace[]>;
  revealInFolder: (targetPath: string) => Promise<boolean>;
  openLogsFolder: () => Promise<boolean>;
  openExternal: (url: string) => Promise<boolean>;
  restartBackend: () => Promise<{ ok: boolean; backendUrl?: string; error?: string }>;
  resetSafeCache: () => Promise<{ ok: boolean; message: string }>;
  notify: (title: string, body: string) => Promise<boolean>;
  getOnboardingState: () => Promise<{ completed: boolean }>;
  setOnboardingCompleted: (completed: boolean) => Promise<void>;
  getUpdateStatus: () => Promise<DesktopUpdateStatus>;
  checkForUpdates: () => Promise<DesktopUpdateStatus>;
  downloadUpdate: () => Promise<DesktopUpdateStatus>;
  installUpdateAndRestart: () => Promise<boolean>;

  getVaultStatus?: () => Promise<DesktopVaultStatus>;
  encryptWithKeychain?: (
    plaintext: string,
  ) => Promise<{ ok: boolean; ciphertext: string; backend: "os-keychain" | "local-keyfile" }>;
  decryptWithKeychain?: (ciphertext: string) => Promise<string | null>;

  previewNavigate?: (payload: {
    url: string;
    bounds?: DesktopPreviewBounds;
    visible?: boolean;
  }) => Promise<{ ok: boolean; url?: string; partition?: string; error?: string }>;
  previewSetBounds?: (bounds: DesktopPreviewBounds) => Promise<{ ok: boolean }>;
  previewSetVisible?: (visible: boolean) => Promise<{ ok: boolean; visible: boolean }>;
  previewReload?: () => Promise<{ ok: boolean; error?: string }>;
  previewClose?: () => Promise<{ ok: boolean }>;
  previewGetState?: () => Promise<{
    ok: boolean;
    mounted: boolean;
    visible: boolean;
    url: string;
    partition: string;
  }>;

  terminalCreate?: (opts?: {
    title?: string;
    cwd?: string;
  }) => Promise<{ ok: boolean; session?: DesktopTerminalSummary; error?: string }>;
  terminalWrite?: (id: string, input: string) => Promise<{ ok: boolean; error?: string }>;
  terminalRead?: (
    id: string,
  ) => Promise<{ ok: boolean; session?: DesktopTerminalSummary; lines?: string[]; error?: string }>;
  terminalList?: () => Promise<{ ok: boolean; sessions: DesktopTerminalSummary[] }>;
  terminalClose?: (id: string) => Promise<{ ok: boolean; error?: string }>;

  onMenuCommand: (listener: (command: DesktopMenuCommand) => void) => () => void;
  onUpdateStatus: (listener: (status: DesktopUpdateStatus) => void) => () => void;
  onPreviewConsole?: (listener: (entry: DesktopPreviewConsoleEntry) => void) => () => void;
  onPreviewNetwork?: (listener: (entry: DesktopPreviewNetworkEntry) => void) => () => void;
  onPreviewNavigated?: (
    listener: (info: { url: string; title?: string; loaded?: boolean }) => void,
  ) => () => void;
  onTerminalData?: (
    listener: (payload: { id: string; channel: "stdout" | "stderr"; text: string }) => void,
  ) => () => void;
  onTerminalExit?: (listener: (payload: { id: string; exitCode: number | null }) => void) => () => void;
}

export type ThryvexaDesktopBridge = NexusDesktopBridge;

declare global {
  interface Window {
    thryvexaDesktop?: NexusDesktopBridge;
    nexusDesktop?: NexusDesktopBridge;
  }
}

export function getThryvexaDesktop(): NexusDesktopBridge | null {
  if (typeof window === "undefined") return null;
  const bridge = window.thryvexaDesktop ?? window.nexusDesktop;
  if (!bridge || bridge.isDesktop !== true) return null;
  return bridge;
}

export function getNexusDesktop(): NexusDesktopBridge | null {
  return getThryvexaDesktop();
}

/**
 * Hydration-safe React hook returning the desktop bridge only after mount,
 * preventing React SSR/client hydration mismatches (#418) in Electron.
 */
export function useNexusDesktop(): NexusDesktopBridge | null {
  const [desktop, setDesktop] = useState<NexusDesktopBridge | null>(null);
  useEffect(() => {
    setDesktop(getThryvexaDesktop());
  }, []);
  return desktop;
}

export function useThryvexaDesktop(): NexusDesktopBridge | null {
  return useNexusDesktop();
}

export async function switchDesktopWorkspaceFolder(folderPath: string): Promise<{
  ok: boolean;
  path?: string;
  error?: string;
}> {
  const desktop = getThryvexaDesktop();
  if (!desktop) return { ok: false, error: "Desktop bridge unavailable." };

  const ipcRes = await desktop.setActiveWorkspace(folderPath);
  if (!ipcRes.ok) {
    return { ok: false, error: ipcRes.error || "Could not switch desktop folder." };
  }

  const res = await fetch("/api/desktop/workspace", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path: ipcRes.activeWorkspacePath }),
  });
  if (!res.ok) {
    // Allow unauthenticated Explorer reload via desktop-state.json written by Main IPC
    return { ok: true, path: ipcRes.activeWorkspacePath };
  }

  return { ok: true, path: ipcRes.activeWorkspacePath };
}
