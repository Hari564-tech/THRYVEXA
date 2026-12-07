import { app } from "electron";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export interface RecentWorkspace {
  path: string;
  name: string;
  lastOpenedAt: string;
}

export interface WindowBoundsState {
  x?: number;
  y?: number;
  width: number;
  height: number;
  isMaximized?: boolean;
}

export interface DesktopState {
  activeWorkspacePath?: string;
  recentWorkspaces: RecentWorkspace[];
  onboardingCompleted: boolean;
  windowBounds: WindowBoundsState;
}

const DEFAULT_STATE: DesktopState = {
  recentWorkspaces: [],
  onboardingCompleted: false,
  windowBounds: {
    width: 1440,
    height: 900,
    isMaximized: false,
  },
};

export interface DesktopPaths {
  userDataDir: string;
  stateFile: string;
  pgliteDataDir: string;
  authDataDir: string;
  logsDir: string;
  mainLogFile: string;
  cacheDir: string;
  defaultWorkspaceDir: string;
}

export function getDesktopPaths(): DesktopPaths {
  const userDataDir = app.getPath("userData");
  const logsDir = join(userDataDir, "logs");
  return {
    userDataDir,
    stateFile: join(userDataDir, "desktop-state.json"),
    pgliteDataDir: join(userDataDir, "data", "pglite"),
    authDataDir: join(userDataDir, "auth"),
    logsDir,
    mainLogFile: join(logsDir, "main.log"),
    cacheDir: join(userDataDir, "cache"),
    defaultWorkspaceDir: join(userDataDir, "workspaces", "starter-workspace"),
  };
}

export function ensureDesktopDirectories(): DesktopPaths {
  const paths = getDesktopPaths();
  mkdirSync(paths.userDataDir, { recursive: true });
  mkdirSync(paths.pgliteDataDir, { recursive: true });
  mkdirSync(paths.authDataDir, { recursive: true });
  mkdirSync(paths.logsDir, { recursive: true });
  mkdirSync(paths.cacheDir, { recursive: true });
  mkdirSync(paths.defaultWorkspaceDir, { recursive: true });
  return paths;
}

export function logDesktopLine(scope: string, message: string): void {
  try {
    const paths = ensureDesktopDirectories();
    try {
      if (existsSync(paths.mainLogFile) && statSync(paths.mainLogFile).size > 5 * 1024 * 1024) {
        const rotated = `${paths.mainLogFile}.1`;
        renameSync(paths.mainLogFile, rotated);
      }
    } catch {
      /* ignore rotation race */
    }
    const line = `[${new Date().toISOString()}] [${scope}] ${message.replace(/\r?\n$/, "")}\n`;
    appendFileSync(paths.mainLogFile, line, "utf8");
  } catch {
    /* logging must never crash main process */
  }
}

export function loadDesktopState(): DesktopState {
  const paths = ensureDesktopDirectories();
  if (!existsSync(paths.stateFile)) {
    return {
      ...DEFAULT_STATE,
      recentWorkspaces: [],
      windowBounds: { ...DEFAULT_STATE.windowBounds },
    };
  }
  try {
    const parsed = JSON.parse(readFileSync(paths.stateFile, "utf8")) as Partial<DesktopState>;
    const bounds = parsed.windowBounds;
    return {
      activeWorkspacePath: typeof parsed.activeWorkspacePath === "string" ? parsed.activeWorkspacePath : undefined,
      recentWorkspaces: Array.isArray(parsed.recentWorkspaces)
        ? parsed.recentWorkspaces.filter(
            (r): r is RecentWorkspace =>
              Boolean(r && typeof r.path === "string" && typeof r.name === "string"),
          )
        : [],
      onboardingCompleted: Boolean(parsed.onboardingCompleted),
      windowBounds: {
        x: typeof bounds?.x === "number" ? bounds.x : undefined,
        y: typeof bounds?.y === "number" ? bounds.y : undefined,
        width: typeof bounds?.width === "number" && bounds.width >= 800 ? bounds.width : 1440,
        height: typeof bounds?.height === "number" && bounds.height >= 600 ? bounds.height : 900,
        isMaximized: Boolean(bounds?.isMaximized),
      },
    };
  } catch {
    return {
      ...DEFAULT_STATE,
      recentWorkspaces: [],
      windowBounds: { ...DEFAULT_STATE.windowBounds },
    };
  }
}

export function saveDesktopState(partial: Partial<DesktopState>): DesktopState {
  const current = loadDesktopState();
  const merged: DesktopState = {
    ...current,
    ...partial,
    recentWorkspaces: partial.recentWorkspaces ?? current.recentWorkspaces,
    windowBounds: partial.windowBounds ?? current.windowBounds,
  };
  const paths = ensureDesktopDirectories();
  mkdirSync(dirname(paths.stateFile), { recursive: true });
  writeFileSync(paths.stateFile, JSON.stringify(merged, null, 2), "utf8");
  return merged;
}
