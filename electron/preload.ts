import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";

const desktopBridge = {
  isDesktop: true as const,
  platform: process.platform,
  getInfo: () => ipcRenderer.invoke("nexus:app:getInfo"),
  openFolderDialog: (defaultPath?: string) => ipcRenderer.invoke("nexus:dialog:openFolder", defaultPath),
  openFileDialog: (defaultPath?: string) => ipcRenderer.invoke("nexus:dialog:openFile", defaultPath),
  setActiveWorkspace: (folderPath: string) =>
    ipcRenderer.invoke("nexus:workspace:setActive", folderPath),
  removeRecentWorkspace: (folderPath: string) =>
    ipcRenderer.invoke("nexus:workspace:removeRecent", folderPath),
  revealInFolder: (targetPath: string) =>
    ipcRenderer.invoke("nexus:app:revealInFolder", targetPath),
  openLogsFolder: () => ipcRenderer.invoke("nexus:app:openLogsFolder"),
  openExternal: (url: string) => ipcRenderer.invoke("nexus:app:openExternal", url),
  restartBackend: () => ipcRenderer.invoke("nexus:app:restartBackend"),
  resetSafeCache: () => ipcRenderer.invoke("nexus:app:resetSafeCache"),
  notify: (title: string, body: string) => ipcRenderer.invoke("nexus:app:notify", title, body),
  getOnboardingState: () => ipcRenderer.invoke("nexus:onboarding:get"),
  setOnboardingCompleted: (completed: boolean) =>
    ipcRenderer.invoke("nexus:onboarding:setCompleted", completed),
  getUpdateStatus: () => ipcRenderer.invoke("nexus:updater:getStatus"),
  checkForUpdates: () => ipcRenderer.invoke("nexus:updater:check"),
  downloadUpdate: () => ipcRenderer.invoke("nexus:updater:download"),
  installUpdateAndRestart: () => ipcRenderer.invoke("nexus:updater:install"),

  // Vault keychain IPC
  getVaultStatus: () => ipcRenderer.invoke("thryvexa:vault-status"),
  encryptWithKeychain: (plaintext: string) =>
    ipcRenderer.invoke("thryvexa:vault-encrypt", plaintext),
  decryptWithKeychain: (ciphertext: string) =>
    ipcRenderer.invoke("thryvexa:vault-decrypt", ciphertext),

  // Isolated WebContentsView preview IPC
  previewNavigate: (payload: {
    url: string;
    bounds?: { x: number; y: number; width: number; height: number };
    visible?: boolean;
  }) => ipcRenderer.invoke("thryvexa:preview-navigate", payload),
  previewSetBounds: (bounds: { x: number; y: number; width: number; height: number }) =>
    ipcRenderer.invoke("thryvexa:preview-set-bounds", bounds),
  previewSetVisible: (visible: boolean) =>
    ipcRenderer.invoke("thryvexa:preview-set-visible", visible),
  previewReload: () => ipcRenderer.invoke("thryvexa:preview-reload"),
  previewClose: () => ipcRenderer.invoke("thryvexa:preview-close"),
  previewGetState: () => ipcRenderer.invoke("thryvexa:preview-get-state"),

  // Desktop pure-Node terminal IPC
  terminalCreate: (opts?: { title?: string; cwd?: string }) =>
    ipcRenderer.invoke("thryvexa:terminal-create", opts),
  terminalWrite: (id: string, input: string) =>
    ipcRenderer.invoke("thryvexa:terminal-write", { id, input }),
  terminalRead: (id: string) => ipcRenderer.invoke("thryvexa:terminal-read", id),
  terminalList: () => ipcRenderer.invoke("thryvexa:terminal-list"),
  terminalClose: (id: string) => ipcRenderer.invoke("thryvexa:terminal-close", id),

  onMenuCommand: (listener: (command: unknown) => void) => {
    const wrapped = (_event: IpcRendererEvent, command: unknown) => listener(command);
    ipcRenderer.on("nexus:desktop:command", wrapped);
    return () => ipcRenderer.removeListener("nexus:desktop:command", wrapped);
  },
  onUpdateStatus: (listener: (status: unknown) => void) => {
    const wrapped = (_event: IpcRendererEvent, status: unknown) => listener(status);
    ipcRenderer.on("nexus:updater:status", wrapped);
    return () => ipcRenderer.removeListener("nexus:updater:status", wrapped);
  },
  onPreviewConsole: (listener: (entry: unknown) => void) => {
    const wrapped = (_event: IpcRendererEvent, entry: unknown) => listener(entry);
    ipcRenderer.on("thryvexa:preview-console", wrapped);
    return () => ipcRenderer.removeListener("thryvexa:preview-console", wrapped);
  },
  onPreviewNetwork: (listener: (entry: unknown) => void) => {
    const wrapped = (_event: IpcRendererEvent, entry: unknown) => listener(entry);
    ipcRenderer.on("thryvexa:preview-network", wrapped);
    return () => ipcRenderer.removeListener("thryvexa:preview-network", wrapped);
  },
  onPreviewNavigated: (listener: (info: unknown) => void) => {
    const wrapped = (_event: IpcRendererEvent, info: unknown) => listener(info);
    ipcRenderer.on("thryvexa:preview-navigated", wrapped);
    return () => ipcRenderer.removeListener("thryvexa:preview-navigated", wrapped);
  },
  onTerminalData: (listener: (payload: unknown) => void) => {
    const wrapped = (_event: IpcRendererEvent, payload: unknown) => listener(payload);
    ipcRenderer.on("thryvexa:terminal-data", wrapped);
    return () => ipcRenderer.removeListener("thryvexa:terminal-data", wrapped);
  },
  onTerminalExit: (listener: (payload: unknown) => void) => {
    const wrapped = (_event: IpcRendererEvent, payload: unknown) => listener(payload);
    ipcRenderer.on("thryvexa:terminal-exit", wrapped);
    return () => ipcRenderer.removeListener("thryvexa:terminal-exit", wrapped);
  },
};

const recoveryBridge = {
  getErrorDetail: () => ipcRenderer.invoke("nexus:recovery:getErrorDetail"),
  retryBackend: () => ipcRenderer.invoke("nexus:recovery:retry"),
  openLogsFolder: () => ipcRenderer.invoke("nexus:app:openLogsFolder"),
  resetSafeCache: () => ipcRenderer.invoke("nexus:app:resetSafeCache"),
  onSplashStatus: (listener: (payload: { message: string; version?: string }) => void) => {
    const wrapped = (_event: IpcRendererEvent, payload: { message: string; version?: string }) =>
      listener(payload);
    ipcRenderer.on("nexus:splash:status", wrapped);
    return () => ipcRenderer.removeListener("nexus:splash:status", wrapped);
  },
  onErrorDetail: (listener: (msg: string) => void) => {
    const wrapped = (_event: IpcRendererEvent, msg: string) => listener(msg);
    ipcRenderer.on("nexus:recovery:errorDetail", wrapped);
    return () => ipcRenderer.removeListener("nexus:recovery:errorDetail", wrapped);
  },
};

contextBridge.exposeInMainWorld("thryvexaDesktop", desktopBridge);
contextBridge.exposeInMainWorld("nexusDesktop", desktopBridge);
contextBridge.exposeInMainWorld("nexusDesktopRecovery", recoveryBridge);
