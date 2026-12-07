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
