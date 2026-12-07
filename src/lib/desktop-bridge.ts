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
  onMenuCommand: (listener: (command: DesktopMenuCommand) => void) => () => void;
  onUpdateStatus: (listener: (status: DesktopUpdateStatus) => void) => () => void;
}

declare global {
  interface Window {
    thryvexaDesktop?: NexusDesktopBridge;
    nexusDesktop?: NexusDesktopBridge;
  }
}

export function getNexusDesktop(): NexusDesktopBridge | null {
  if (typeof window === "undefined") return null;
  const bridge = window.thryvexaDesktop ?? window.nexusDesktop;
  if (!bridge || bridge.isDesktop !== true) return null;
  return bridge;
}

/**
 * Hydration-safe React hook returning the desktop bridge only after mount,
 * preventing React SSR/client hydration mismatches (#418) in Electron.
 */
export function useNexusDesktop(): NexusDesktopBridge | null {
  const [desktop, setDesktop] = useState<NexusDesktopBridge | null>(null);
  useEffect(() => {
    setDesktop(getNexusDesktop());
  }, []);
  return desktop;
}

export async function switchDesktopWorkspaceFolder(folderPath: string): Promise<{
  ok: boolean;
  path?: string;
  error?: string;
}> {
  const desktop = getNexusDesktop();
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
