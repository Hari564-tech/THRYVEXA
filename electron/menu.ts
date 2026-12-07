import { Menu, app, dialog, type BrowserWindow, type MenuItemConstructorOptions } from "electron";
import type { RecentWorkspace } from "./state";

export interface MenuHooks {
  getWindow: () => BrowserWindow | null;
  getRecentWorkspaces: () => RecentWorkspace[];
  onOpenFolder: () => void;
  onOpenRecent: (folderPath: string) => void;
  onOpenLogs: () => void;
  onCheckUpdates: () => void;
  onRestartBackend: () => void;
  sendCommand: (command: Record<string, unknown>) => void;
}

export function buildApplicationMenu(hooks: MenuHooks): Menu {
  const recent = hooks.getRecentWorkspaces();
  const isMac = process.platform === "darwin";

  const recentSubmenu: MenuItemConstructorOptions[] =
    recent.length > 0
      ? recent.slice(0, 8).map((item) => ({
          label: `${item.name} — ${item.path}`,
          click: () => hooks.onOpenRecent(item.path),
        }))
      : [{ label: "No recent folders yet", enabled: false }];

  const template: MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              {
                label: "About THRYVEXA",
                click: () => hooks.sendCommand({ type: "open-about" }),
              },
              { type: "separator" as const },
              {
                label: "Settings...",
                accelerator: "CmdOrCtrl+,",
                click: () => hooks.sendCommand({ type: "open-settings" }),
              },
              { type: "separator" as const },
              { role: "services" as const },
              { type: "separator" as const },
              { role: "hide" as const },
              { role: "hideOthers" as const },
              { role: "unhide" as const },
              { type: "separator" as const },
              { role: "quit" as const },
            ],
          },
        ]
      : []),
    {
      label: "File",
      submenu: [
        {
          label: "Open Folder...",
          accelerator: "CmdOrCtrl+O",
          click: () => hooks.onOpenFolder(),
        },
        {
          label: "Open Recent",
          submenu: recentSubmenu,
        },
        { type: "separator" },
        {
          label: "Settings...",
          accelerator: "CmdOrCtrl+,",
          click: () => hooks.sendCommand({ type: "open-settings" }),
        },
        { type: "separator" },
        isMac ? { role: "close" } : { role: "quit" },
      ],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
      ],
    },
    {
      label: "View",
      submenu: [
        {
          label: "Command Palette...",
          accelerator: "CmdOrCtrl+K",
          click: () => hooks.sendCommand({ type: "open-command-palette" }),
        },
        {
          label: "Toggle File Explorer",
          accelerator: "CmdOrCtrl+B",
          click: () => hooks.sendCommand({ type: "toggle-sidebar" }),
        },
        {
          label: "Toggle Terminal Panel",
          accelerator: "CmdOrCtrl+`",
          click: () => hooks.sendCommand({ type: "toggle-terminal" }),
        },
        { type: "separator" },
        { role: "reload" },
        { role: "forceReload" },
        { role: "toggleDevTools" },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    {
      label: "Help",
      submenu: [
        {
          label: "Desktop Onboarding Tour",
          click: () => hooks.sendCommand({ type: "open-onboarding" }),
        },
        {
          label: "Check for Updates...",
          click: () => hooks.onCheckUpdates(),
        },
        { type: "separator" },
        {
          label: "Restart Local Backend",
          click: () => hooks.onRestartBackend(),
        },
        {
          label: "Open Desktop Logs Folder",
          click: () => hooks.onOpenLogs(),
        },
        { type: "separator" },
        {
          label: "About THRYVEXA",
          click: () => {
            const win = hooks.getWindow();
            const opts: Electron.MessageBoxOptions = {
              type: "info",
              title: "About THRYVEXA",
              message: `THRYVEXA v${app.getVersion()}`,
              detail:
                "Autonomous AI Development Platform — Build Beyond Limits.\n" +
                "Powered by Traya Yukti Core.\n" +
                `Electron ${process.versions.electron} · Node ${process.versions.node} · Chromium ${process.versions.chrome}`,
            };
            if (win && !win.isDestroyed()) {
              void dialog.showMessageBox(win, opts);
            } else {
              void dialog.showMessageBox(opts);
            }
          },
        },
      ],
    },
  ];

  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);
  return menu;
}
