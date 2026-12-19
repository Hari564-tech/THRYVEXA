import {
  BrowserWindow,
  ipcMain,
  session,
  WebContentsView,
  type Rectangle,
} from "electron";

export const PREVIEW_PARTITION = "persist:thryvexa-preview";

export interface PreviewBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PreviewConsoleEntry {
  id: string;
  level: "verbose" | "info" | "warning" | "error";
  message: string;
  line: number;
  sourceId: string;
  timestamp: number;
}

export interface PreviewNetworkEntry {
  id: string;
  url: string;
  method: string;
  resourceType: string;
  statusCode: number;
  ok: boolean;
  error?: string;
  timestamp: number;
}

let previewView: WebContentsView | null = null;
let attachedWindow: BrowserWindow | null = null;
let webRequestHooked = false;
let currentVisible = false;
let currentUrl = "";
let currentBounds: PreviewBounds = { x: 0, y: 0, width: 0, height: 0 };

function sanitizeBounds(bounds: PreviewBounds): Rectangle {
  return {
    x: Math.max(0, Math.round(Number(bounds.x) || 0)),
    y: Math.max(0, Math.round(Number(bounds.y) || 0)),
    width: Math.max(0, Math.round(Number(bounds.width) || 0)),
    height: Math.max(0, Math.round(Number(bounds.height) || 0)),
  };
}

function isAllowedPreviewUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  if (trimmed === "about:blank") return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function sendToRenderer(channel: string, payload: unknown): void {
  if (attachedWindow && !attachedWindow.isDestroyed()) {
    attachedWindow.webContents.send(channel, payload);
  }
}

function ensurePreviewSessionHooks(): Electron.Session {
  const previewSession = session.fromPartition(PREVIEW_PARTITION);
  if (!webRequestHooked) {
    webRequestHooked = true;

    previewSession.webRequest.onCompleted((details) => {
      if (!previewView || previewView.webContents.isDestroyed()) return;
      if (typeof details.webContentsId === "number" && details.webContentsId !== previewView.webContents.id) {
        return;
      }
      const entry: PreviewNetworkEntry = {
        id: `net_${details.id}_${Date.now()}`,
        url: details.url,
        method: details.method,
        resourceType: details.resourceType,
        statusCode: details.statusCode,
        ok: details.statusCode >= 200 && details.statusCode < 400,
        timestamp: Date.now(),
      };
      sendToRenderer("thryvexa:preview-network", entry);
    });

    previewSession.webRequest.onErrorOccurred((details) => {
      if (!previewView || previewView.webContents.isDestroyed()) return;
      if (typeof details.webContentsId === "number" && details.webContentsId !== previewView.webContents.id) {
        return;
      }
      const entry: PreviewNetworkEntry = {
        id: `net_${details.id}_${Date.now()}`,
        url: details.url,
        method: details.method,
        resourceType: details.resourceType,
        statusCode: 0,
        ok: false,
        error: details.error,
        timestamp: Date.now(),
      };
      sendToRenderer("thryvexa:preview-network", entry);
    });
  }
  return previewSession;
}

function ensurePreviewView(mainWindow: BrowserWindow): WebContentsView {
  if (previewView && !previewView.webContents.isDestroyed()) {
    if (attachedWindow !== mainWindow) {
      try {
        attachedWindow?.contentView.removeChildView(previewView);
      } catch {
        /* ignore */
      }
      mainWindow.contentView.addChildView(previewView);
      attachedWindow = mainWindow;
    }
    return previewView;
  }

  const previewSession = ensurePreviewSessionHooks();
  const view = new WebContentsView({
    webPreferences: {
      session: previewSession,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  view.setVisible(false);
  mainWindow.contentView.addChildView(view);
  attachedWindow = mainWindow;
  previewView = view;

  view.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedPreviewUrl(url)) {
      void view.webContents.loadURL(url);
    }
    return { action: "deny" };
  });

  view.webContents.on("will-navigate", (event, url) => {
    if (!isAllowedPreviewUrl(url)) {
      event.preventDefault();
    }
  });

  view.webContents.on("console-message", (details, deprecatedLevel, deprecatedMessage, deprecatedLine, deprecatedSourceId) => {
    const rawLevel =
      typeof (details as { level?: unknown }).level === "string"
        ? String((details as { level?: unknown }).level)
        : typeof deprecatedLevel === "number"
          ? (["verbose", "info", "warning", "error"] as const)[deprecatedLevel] ?? "info"
          : "info";

    const level: PreviewConsoleEntry["level"] =
      rawLevel === "error" || rawLevel === "warning" || rawLevel === "verbose" ? rawLevel : "info";

    const message =
      typeof (details as { message?: unknown }).message === "string"
        ? String((details as { message?: unknown }).message)
        : String(deprecatedMessage ?? "");

    const line =
      typeof (details as { lineNumber?: unknown }).lineNumber === "number"
        ? Number((details as { lineNumber?: unknown }).lineNumber)
        : Number(deprecatedLine ?? 0);

    const sourceId =
      typeof (details as { sourceId?: unknown }).sourceId === "string"
        ? String((details as { sourceId?: unknown }).sourceId)
        : String(deprecatedSourceId ?? "");

    const entry: PreviewConsoleEntry = {
      id: `con_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      level,
      message,
      line,
      sourceId,
      timestamp: Date.now(),
    };
    sendToRenderer("thryvexa:preview-console", entry);
  });

  view.webContents.on("did-navigate", (_event, url) => {
    currentUrl = url;
    sendToRenderer("thryvexa:preview-navigated", { url, title: view.webContents.getTitle() });
  });

  view.webContents.on("did-finish-load", () => {
    currentUrl = view.webContents.getURL();
    sendToRenderer("thryvexa:preview-navigated", {
      url: currentUrl,
      title: view.webContents.getTitle(),
      loaded: true,
    });
  });

  view.webContents.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL) => {
    if (errorCode === -3) return; // ERR_ABORTED
    sendToRenderer("thryvexa:preview-console", {
      id: `con_fail_${Date.now()}`,
      level: "error",
      message: `Navigation failed (${errorCode}): ${errorDescription} [${validatedURL}]`,
      line: 0,
      sourceId: validatedURL,
      timestamp: Date.now(),
    } satisfies PreviewConsoleEntry);
  });

  return view;
}

export function setPreviewVisible(visible: boolean): { ok: boolean; visible: boolean } {
  currentVisible = Boolean(visible);
  if (!previewView || previewView.webContents.isDestroyed()) {
    return { ok: true, visible: currentVisible };
  }
  const hasArea = currentBounds.width > 0 && currentBounds.height > 0;
  previewView.setVisible(currentVisible && hasArea);
  if (!currentVisible) {
    previewView.setBounds({ x: 0, y: 0, width: 0, height: 0 });
  } else if (hasArea) {
    previewView.setBounds(sanitizeBounds(currentBounds));
  }
  return { ok: true, visible: currentVisible };
}

export function setPreviewBounds(bounds: PreviewBounds): { ok: boolean } {
  currentBounds = bounds;
  if (!previewView || previewView.webContents.isDestroyed()) {
    return { ok: true };
  }
  const rect = sanitizeBounds(bounds);
  if (currentVisible && rect.width > 0 && rect.height > 0) {
    previewView.setBounds(rect);
    previewView.setVisible(true);
  } else {
    previewView.setVisible(false);
  }
  return { ok: true };
}

export function destroyPreview(): void {
  if (previewView) {
    try {
      attachedWindow?.contentView.removeChildView(previewView);
    } catch {
      /* ignore */
    }
    try {
      if (!previewView.webContents.isDestroyed()) {
        previewView.webContents.close();
      }
    } catch {
      /* ignore */
    }
    previewView = null;
  }
  attachedWindow = null;
  currentVisible = false;
  currentUrl = "";
}

export function registerPreviewIpc(getMainWindow: () => BrowserWindow | null): void {
  ipcMain.handle(
    "thryvexa:preview-navigate",
    async (_event, payload: { url: string; bounds?: PreviewBounds; visible?: boolean }) => {
      const win = getMainWindow();
      if (!win || win.isDestroyed()) {
        return { ok: false, error: "Main window unavailable." };
      }
      const targetUrl = String(payload?.url ?? "").trim();
      if (!isAllowedPreviewUrl(targetUrl)) {
        return { ok: false, error: "Preview URL must use http://, https://, or about:blank." };
      }
      const view = ensurePreviewView(win);
      if (payload.bounds) {
        currentBounds = payload.bounds;
      }
      if (typeof payload.visible === "boolean") {
        currentVisible = payload.visible;
      }
      setPreviewBounds(currentBounds);
      currentUrl = targetUrl;
      await view.webContents.loadURL(targetUrl);
      return { ok: true, url: currentUrl, partition: PREVIEW_PARTITION };
    },
  );

  ipcMain.handle("thryvexa:preview-set-bounds", (_event, bounds: PreviewBounds) => {
    return setPreviewBounds(bounds);
  });

  ipcMain.handle("thryvexa:preview-set-visible", (_event, visible: boolean) => {
    return setPreviewVisible(visible);
  });

  ipcMain.handle("thryvexa:preview-reload", () => {
    if (!previewView || previewView.webContents.isDestroyed()) {
      return { ok: false, error: "No active preview." };
    }
    previewView.webContents.reload();
    return { ok: true };
  });

  ipcMain.handle("thryvexa:preview-close", () => {
    destroyPreview();
    return { ok: true };
  });

  ipcMain.handle("thryvexa:preview-get-state", () => ({
    ok: true,
    mounted: Boolean(previewView && !previewView.webContents.isDestroyed()),
    visible: currentVisible,
    url: currentUrl,
    partition: PREVIEW_PARTITION,
  }));
}
