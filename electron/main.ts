import { app, BrowserWindow, Notification, dialog, ipcMain, shell } from "electron";
import { autoUpdater } from "electron-updater";
import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { basename, isAbsolute, join, resolve } from "node:path";
import { DesktopBackendManager } from "./backend-manager";
import { buildApplicationMenu } from "./menu";
import { destroyPreview, registerPreviewIpc } from "./preview";
import {
  ensureDesktopDirectories,
  getDesktopPaths,
  loadDesktopState,
  logDesktopLine,
  saveDesktopState,
  type RecentWorkspace,
} from "./state";
import { registerTerminalIpc, shutdownDesktopTerminals } from "./terminal";
import { decryptWithKeychain, encryptWithKeychain, getVaultStatus } from "./vault";

let mainWindow: BrowserWindow | null = null;
let splashWindow: BrowserWindow | null = null;

const overrideUserDataDir =
  process.env.THRYVEXA_USER_DATA_DIR?.trim() || process.env.NEXUS_USER_DATA_DIR?.trim();
if (overrideUserDataDir) {
  app.setPath("userData", overrideUserDataDir);
}
let backendManager: DesktopBackendManager | null = null;
let currentBackendUrl: string | null = null;
let latestRecoveryError = "";
let isQuitting = false;

type UpdateState = {
  state: "idle" | "checking" | "available" | "not-available" | "downloading" | "downloaded" | "error" | "unsupported";
  version?: string;
  percent?: number;
  message?: string;
  checkedAt?: string;
};

let updateStatus: UpdateState = { state: "idle" };
let autoUpdaterInstance: typeof autoUpdater | null = null;

function resolveAppIconPath(): string | undefined {
  const candidates = app.isPackaged
    ? [
        join(process.resourcesPath, "icon.ico"),
        join(process.resourcesPath, "icon.png"),
        join(app.getAppPath(), "build", "icon.ico"),
      ]
    : [
        join(app.getAppPath(), "build", "icon.ico"),
        join(process.cwd(), "build", "icon.ico"),
        join(app.getAppPath(), "build", "icon.png"),
      ];
  return candidates.find((p) => existsSync(p));
}

function resolvePagePath(fileName: string): string {
  const candidates = [
    join(__dirname, "pages", fileName),
    join(app.getAppPath(), "electron", "pages", fileName),
    join(process.cwd(), "electron", "pages", fileName),
  ];
  return candidates.find((p) => existsSync(p)) ?? candidates[0];
}

function resolvePreloadPath(): string {
  const candidates = [
    join(__dirname, "preload.js"),
    join(app.getAppPath(), "dist-electron-main", "preload.js"),
    join(process.cwd(), "dist-electron-main", "preload.js"),
  ];
  return candidates.find((p) => existsSync(p)) ?? candidates[0];
}

function isAllowedExternalUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

function isSameBackendOrigin(targetUrl: string): boolean {
  if (!currentBackendUrl) return false;
  try {
    const target = new URL(targetUrl);
    const active = new URL(currentBackendUrl);
    return target.origin === active.origin;
  } catch {
    return false;
  }
}

function pushMenuCommand(command: Record<string, unknown>): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("nexus:desktop:command", command);
  }
}

function setUpdateStatus(next: UpdateState): void {
  updateStatus = next;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("nexus:updater:status", next);
  }
}

function sendSplashStatus(message: string): void {
  if (splashWindow && !splashWindow.isDestroyed()) {
    splashWindow.webContents.send("nexus:splash:status", {
      message,
      version: app.getVersion(),
    });
  }
}

function getEffectiveActiveWorkspace(): string {
  const state = loadDesktopState();
  if (state.activeWorkspacePath && existsSync(state.activeWorkspacePath)) {
    return state.activeWorkspacePath;
  }
  return getDesktopPaths().defaultWorkspaceDir;
}

function refreshApplicationMenu(): void {
  const state = loadDesktopState();
  buildApplicationMenu({
    getWindow: () => mainWindow,
    getRecentWorkspaces: () => state.recentWorkspaces,
    onOpenFolder: () => void triggerNativeOpenFolder(),
    onOpenRecent: (folderPath) => {
      try {
        applyWorkspaceSelection(folderPath);
        pushMenuCommand({ type: "open-recent", path: folderPath });
      } catch (err) {
        logDesktopLine("MAIN", `Failed opening recent workspace: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    onOpenLogs: () => {
      void shell.openPath(getDesktopPaths().logsDir);
    },
    onCheckUpdates: () => {
      void checkForDesktopUpdates(true);
    },
    onRestartBackend: () => {
      void restartBackendAndReload();
    },
    sendCommand: (cmd) => pushMenuCommand(cmd),
  });
}

function applyWorkspaceSelection(folderPath: string): {
  ok: boolean;
  activeWorkspacePath: string;
  recentWorkspaces: RecentWorkspace[];
  error?: string;
} {
  const resolved = resolve(folderPath.trim());
  if (!isAbsolute(resolved) || !existsSync(resolved) || !statSync(resolved).isDirectory()) {
    throw new Error(`Invalid workspace folder: ${folderPath}`);
  }
  const state = loadDesktopState();
  const name = basename(resolved) || resolved;
  const now = new Date().toISOString();
  const nextRecent: RecentWorkspace[] = [
    { path: resolved, name, lastOpenedAt: now },
    ...state.recentWorkspaces.filter((r) => r.path.toLowerCase() !== resolved.toLowerCase()),
  ].slice(0, 12);

  saveDesktopState({
    activeWorkspacePath: resolved,
    recentWorkspaces: nextRecent,
  });
  refreshApplicationMenu();
  return {
    ok: true,
    activeWorkspacePath: resolved,
    recentWorkspaces: nextRecent,
  };
}

async function triggerNativeOpenFolder(defaultPath?: string): Promise<string | null> {
  const win = mainWindow ?? splashWindow;
  const options: Electron.OpenDialogOptions = {
    title: "Open Local Workspace Folder — THRYVEXA",
    defaultPath: defaultPath && existsSync(defaultPath) ? defaultPath : getEffectiveActiveWorkspace(),
    properties: ["openDirectory", "createDirectory"],
  };
  const res = win && !win.isDestroyed()
    ? await dialog.showOpenDialog(win, options)
    : await dialog.showOpenDialog(options);
  if (res.canceled || res.filePaths.length === 0) {
    return null;
  }
  const chosen = res.filePaths[0];
  try {
    applyWorkspaceSelection(chosen);
    pushMenuCommand({ type: "open-recent", path: chosen });
  } catch (err) {
    logDesktopLine("MAIN", `Folder open rejected: ${err instanceof Error ? err.message : String(err)}`);
  }
  return chosen;
}

function showSplashWindow(): void {
  if (splashWindow && !splashWindow.isDestroyed()) return;
  splashWindow = new BrowserWindow({
    width: 480,
    height: 390,
    frame: false,
    resizable: false,
    movable: true,
    center: true,
    show: true,
    backgroundColor: "#080A08",
    icon: resolveAppIconPath(),
    webPreferences: {
      preload: resolvePreloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  void splashWindow.loadFile(resolvePagePath("splash.html"));
  splashWindow.webContents.once("did-finish-load", () => {
    sendSplashStatus("Starting THRYVEXA workspace engine...");
  });
}

function createOrFocusMainWindow(): BrowserWindow {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    return mainWindow;
  }

  const state = loadDesktopState();
  const bounds = state.windowBounds;
  const win = new BrowserWindow({
    width: bounds.width || 1440,
    height: bounds.height || 900,
    x: bounds.x,
    y: bounds.y,
    minWidth: 960,
    minHeight: 620,
    show: false,
    title: "THRYVEXA — Autonomous AI Development Platform",
    backgroundColor: "#080A08",
    icon: resolveAppIconPath(),
    autoHideMenuBar: false,
    webPreferences: {
      preload: resolvePreloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
    },
  });

  if (bounds.isMaximized) {
    win.maximize();
  }

  const persistBounds = () => {
    if (win.isDestroyed()) return;
    const isMax = win.isMaximized();
    const normal = win.getNormalBounds();
    saveDesktopState({
      windowBounds: {
        x: normal.x,
        y: normal.y,
        width: normal.width,
        height: normal.height,
        isMaximized: isMax,
      },
    });
  };

  win.on("resize", persistBounds);
  win.on("move", persistBounds);
  win.on("maximize", persistBounds);
  win.on("unmaximize", persistBounds);
  win.on("close", persistBounds);
  win.on("closed", () => {
    destroyPreview();
    if (mainWindow === win) mainWindow = null;
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternalUrl(url) && !isSameBackendOrigin(url)) {
      void shell.openExternal(url);
    }
    return { action: "deny" };
  });

  win.webContents.on("will-navigate", (event, url) => {
    if (url.startsWith("file://") && url.includes("recovery.html")) return;
    if (!isSameBackendOrigin(url)) {
      event.preventDefault();
      if (isAllowedExternalUrl(url)) {
        void shell.openExternal(url);
      }
    }
  });

  mainWindow = win;
  refreshApplicationMenu();
  return win;
}

function showRecoveryPage(errorDetail: string): void {
  latestRecoveryError = errorDetail;
  const win = createOrFocusMainWindow();
  if (splashWindow && !splashWindow.isDestroyed()) {
    splashWindow.close();
    splashWindow = null;
  }
  void win.loadFile(resolvePagePath("recovery.html")).then(() => {
    if (!win.isDestroyed()) {
      win.show();
      win.webContents.send("nexus:recovery:errorDetail", errorDetail);
    }
  });
}

async function restartBackendAndReload(): Promise<{ ok: boolean; backendUrl?: string; error?: string }> {
  if (!backendManager) {
    return { ok: false, error: "Backend manager unavailable." };
  }
  try {
    const nextUrl = await backendManager.restart();
    currentBackendUrl = nextUrl;
    const win = createOrFocusMainWindow();
    await win.loadURL(nextUrl);
    if (!win.isVisible()) win.show();
    return { ok: true, backendUrl: nextUrl };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    showRecoveryPage(msg);
    return { ok: false, error: msg };
  }
}

function initAutoUpdater(): void {
  if (!app.isPackaged) {
    setUpdateStatus({ state: "unsupported", message: "Auto-update checks activate in packaged desktop builds." });
    return;
  }
  try {
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdaterInstance = autoUpdater;

    autoUpdater.on("checking-for-update", () => {
      setUpdateStatus({ state: "checking", checkedAt: new Date().toISOString() });
    });
    autoUpdater.on("update-available", (info: unknown) => {
      const version =
        info && typeof info === "object" && "version" in info
          ? String((info as { version: unknown }).version)
          : undefined;
      setUpdateStatus({
        state: "available",
        version,
        checkedAt: new Date().toISOString(),
        message: version ? `THRYVEXA v${version} is available.` : "A newer version is available.",
      });
    });
    autoUpdater.on("update-not-available", () => {
      setUpdateStatus({
        state: "not-available",
        version: app.getVersion(),
        checkedAt: new Date().toISOString(),
        message: "You are on the latest available release.",
      });
    });
    autoUpdater.on("download-progress", (progress: unknown) => {
      const percent =
        progress && typeof progress === "object" && "percent" in progress
          ? Math.round(Number((progress as { percent: unknown }).percent) || 0)
          : 0;
      setUpdateStatus({
        state: "downloading",
        percent,
        message: `Downloading update (${percent}%)...`,
      });
    });
    autoUpdater.on("update-downloaded", (info: unknown) => {
      const version =
        info && typeof info === "object" && "version" in info
          ? String((info as { version: unknown }).version)
          : undefined;
      setUpdateStatus({
        state: "downloaded",
        version,
        percent: 100,
        message: "Update ready to install. Restart THRYVEXA to apply.",
      });
    });
    autoUpdater.on("error", (err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      logDesktopLine("UPDATER", `Update check error: ${message}`);
      setUpdateStatus({
        state: "error",
        checkedAt: new Date().toISOString(),
        message: "Could not reach update feed (offline or no published release configured).",
      });
    });
  } catch (err) {
    logDesktopLine("UPDATER", `AutoUpdater unavailable: ${err instanceof Error ? err.message : String(err)}`);
    setUpdateStatus({ state: "unsupported", message: "Updater module unavailable." });
  }
}

async function checkForDesktopUpdates(interactive = false): Promise<UpdateState> {
  if (!app.isPackaged || !autoUpdaterInstance) {
    const res: UpdateState = {
      state: "unsupported",
      version: app.getVersion(),
      checkedAt: new Date().toISOString(),
      message: "Auto-updates only run in packaged THRYVEXA releases.",
    };
    setUpdateStatus(res);
    if (interactive) {
      pushMenuCommand({ type: "check-updates" });
    }
    return res;
  }
  try {
    await autoUpdaterInstance.checkForUpdates();
    return updateStatus;
  } catch (err) {
    const next: UpdateState = {
      state: "error",
      checkedAt: new Date().toISOString(),
      message: err instanceof Error ? err.message : "Update check failed.",
    };
    setUpdateStatus(next);
    return next;
  }
}

function registerIpcHandlers(): void {
  ipcMain.handle("nexus:app:getInfo", () => {
    const paths = getDesktopPaths();
    const state = loadDesktopState();
    const status = backendManager?.getStatus();
    return {
      isDesktop: true,
      appName: app.getName(),
      version: app.getVersion(),
      platform: process.platform,
      arch: process.arch,
      packaged: app.isPackaged,
      userDataDir: paths.userDataDir,
      logsDir: paths.logsDir,
      backendUrl: currentBackendUrl ?? status?.url ?? "",
      backendPid: status?.pid ?? null,
      activeWorkspacePath: getEffectiveActiveWorkspace(),
      recentWorkspaces: state.recentWorkspaces,
      onboardingCompleted: state.onboardingCompleted,
    };
  });

  ipcMain.handle("nexus:dialog:openFolder", (_event, defaultPath?: string) =>
    triggerNativeOpenFolder(defaultPath),
  );

  ipcMain.handle("nexus:dialog:openFile", async (_event, defaultPath?: string) => {
    const win = mainWindow;
    const options: Electron.OpenDialogOptions = {
      title: "Select File — THRYVEXA",
      defaultPath: defaultPath && existsSync(defaultPath) ? defaultPath : getEffectiveActiveWorkspace(),
      properties: ["openFile"],
    };
    const res = win && !win.isDestroyed()
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options);
    return res.canceled || res.filePaths.length === 0 ? null : res.filePaths[0];
  });

  ipcMain.handle("nexus:workspace:setActive", (_event, folderPath: string) => {
    try {
      return applyWorkspaceSelection(folderPath);
    } catch (err) {
      return {
        ok: false,
        activeWorkspacePath: getEffectiveActiveWorkspace(),
        recentWorkspaces: loadDesktopState().recentWorkspaces,
        error: err instanceof Error ? err.message : "Invalid folder.",
      };
    }
  });

  ipcMain.handle("nexus:workspace:removeRecent", (_event, folderPath: string) => {
    const state = loadDesktopState();
    const next = state.recentWorkspaces.filter(
      (r) => r.path.toLowerCase() !== String(folderPath).toLowerCase(),
    );
    saveDesktopState({ recentWorkspaces: next });
    refreshApplicationMenu();
    return next;
  });

  ipcMain.handle("nexus:app:revealInFolder", (_event, targetPath: string) => {
    if (!targetPath || typeof targetPath !== "string") return false;
    const resolved = resolve(targetPath);
    if (!existsSync(resolved)) return false;
    shell.showItemInFolder(resolved);
    return true;
  });

  ipcMain.handle("nexus:app:openLogsFolder", async () => {
    const paths = ensureDesktopDirectories();
    await shell.openPath(paths.logsDir);
    return true;
  });

  ipcMain.handle("nexus:app:openExternal", async (_event, url: string) => {
    if (!isAllowedExternalUrl(url)) return false;
    await shell.openExternal(url);
    return true;
  });

  ipcMain.handle("nexus:app:restartBackend", () => restartBackendAndReload());

  ipcMain.handle("nexus:app:resetSafeCache", () => {
    const paths = ensureDesktopDirectories();
    try {
      for (const entry of readdirSync(paths.cacheDir)) {
        rmSync(join(paths.cacheDir, entry), { recursive: true, force: true });
      }
      if (mainWindow && !mainWindow.isDestroyed()) {
        void mainWindow.webContents.session.clearCache();
      }
      return {
        ok: true,
        message: "Cleared desktop HTTP cache cleanly. Local database and projects preserved.",
      };
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : "Cache cleanup failed.",
      };
    }
  });

  ipcMain.handle("nexus:app:notify", (_event, title: string, body: string) => {
    if (!Notification.isSupported()) return false;
    new Notification({
      title: String(title || "THRYVEXA").slice(0, 80),
      body: String(body || "").slice(0, 220),
      icon: resolveAppIconPath(),
    }).show();
    return true;
  });

  ipcMain.handle("thryvexa:vault-status", () => getVaultStatus());
  ipcMain.handle("thryvexa:vault-encrypt", (_event, plaintext: string) =>
    encryptWithKeychain(String(plaintext ?? "")),
  );
  ipcMain.handle("thryvexa:vault-decrypt", (_event, ciphertext: string) =>
    decryptWithKeychain(String(ciphertext ?? "")),
  );

  registerPreviewIpc(() => mainWindow);
  registerTerminalIpc(() => mainWindow, getEffectiveActiveWorkspace);

  ipcMain.handle("nexus:onboarding:get", () => ({
    completed: loadDesktopState().onboardingCompleted,
  }));

  ipcMain.handle("nexus:onboarding:setCompleted", (_event, completed: boolean) => {
    saveDesktopState({ onboardingCompleted: Boolean(completed) });
  });

  ipcMain.handle("nexus:updater:getStatus", () => updateStatus);
  ipcMain.handle("nexus:updater:check", () => checkForDesktopUpdates(false));
  ipcMain.handle("nexus:updater:download", async () => {
    if (!app.isPackaged || !autoUpdaterInstance) return updateStatus;
    try {
      await autoUpdaterInstance.downloadUpdate();
      return updateStatus;
    } catch (err) {
      const next: UpdateState = {
        state: "error",
        message: err instanceof Error ? err.message : "Failed downloading update.",
      };
      setUpdateStatus(next);
      return next;
    }
  });
  ipcMain.handle("nexus:updater:install", () => {
    if (!app.isPackaged || !autoUpdaterInstance || updateStatus.state !== "downloaded") {
      return false;
    }
    isQuitting = true;
    void backendManager?.stop().finally(() => {
      autoUpdaterInstance?.quitAndInstall();
    });
    return true;
  });

  ipcMain.handle("nexus:recovery:getErrorDetail", () => latestRecoveryError);
  ipcMain.handle("nexus:recovery:retry", () => restartBackendAndReload());
}

async function bootstrapDesktop(): Promise<void> {
  app.setName("THRYVEXA");
  app.setAppUserModelId("com.trayayukticore.thryvexa");
  ensureDesktopDirectories();
  logDesktopLine("MAIN", `Launching THRYVEXA v${app.getVersion()} (packaged=${String(app.isPackaged)})`);

  registerIpcHandlers();
  initAutoUpdater();
  showSplashWindow();
  refreshApplicationMenu();

  backendManager = new DesktopBackendManager({
    onStatusMessage: (msg) => sendSplashStatus(msg),
    onBeforeStop: () => {
      shutdownDesktopTerminals();
      destroyPreview();
    },
    onUnexpectedExit: async (errorMsg) => {
      if (isQuitting) return;
      if (backendManager?.canAutoRestart()) {
        logDesktopLine("MAIN", "Attempting automatic backend recovery restart...");
        const res = await restartBackendAndReload();
        if (res.ok) return;
      }
      showRecoveryPage(errorMsg);
    },
  });

  const splashShownAt = Date.now();
  try {
    const url = await backendManager.start();
    currentBackendUrl = url;
    sendSplashStatus("Loading THRYVEXA workstation...");
    const win = createOrFocusMainWindow();
    await win.loadURL(url);
    const elapsedMs = Date.now() - splashShownAt;
    const minSplashDurationMs = 1500;
    if (elapsedMs < minSplashDurationMs) {
      await new Promise((resolveDelay) => setTimeout(resolveDelay, minSplashDurationMs - elapsedMs));
    }
    if (splashWindow && !splashWindow.isDestroyed()) {
      splashWindow.close();
      splashWindow = null;
    }
    win.show();
    win.focus();

    // Automatically check GitHub Releases for newer THRYVEXA versions after launch + every 4 hours
    if (app.isPackaged && process.env.THRYVEXA_DISABLE_AUTO_UPDATE_CHECK !== "1") {
      setTimeout(() => {
        void checkForDesktopUpdates(false);
      }, 8_000).unref();
      setInterval(() => {
        void checkForDesktopUpdates(false);
      }, 4 * 60 * 60 * 1000).unref();
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logDesktopLine("MAIN", `Startup failure: ${msg}`);
    showRecoveryPage(msg);
  }
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    } else if (splashWindow && !splashWindow.isDestroyed()) {
      splashWindow.focus();
    }
  });

  void app.whenReady().then(bootstrapDesktop);
}

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0 && currentBackendUrl) {
    const win = createOrFocusMainWindow();
    void win.loadURL(currentBackendUrl).then(() => win.show());
  }
});

app.on("before-quit", (event) => {
  if (isQuitting) return;
  isQuitting = true;
  shutdownDesktopTerminals();
  destroyPreview();
  if (backendManager) {
    event.preventDefault();
    void backendManager.stop().finally(() => {
      app.exit(0);
    });
  }
});
