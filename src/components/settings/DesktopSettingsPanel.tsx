import { useEffect, useState } from "react";
import {
  Download,
  ExternalLink,
  FolderOpen,
  HardDrive,
  RefreshCw,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import {
  switchDesktopWorkspaceFolder,
  useNexusDesktop,
  type DesktopAppInfo,
  type DesktopUpdateStatus,
} from "@/lib/desktop-bridge";
import { useIdeStore } from "@/lib/ide-store";

export function DesktopSettingsPanel() {
  const desktop = useNexusDesktop();
  const [info, setInfo] = useState<DesktopAppInfo | null>(null);
  const [updateStatus, setUpdateStatus] = useState<DesktopUpdateStatus>({ state: "idle" });
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    if (!desktop) return;
    let active = true;
    void desktop.getInfo().then((d) => {
      if (active) setInfo(d);
    });
    void desktop.getUpdateStatus().then((u) => {
      if (active) setUpdateStatus(u);
    });
    const unsub = desktop.onUpdateStatus((next) => {
      if (active) setUpdateStatus(next);
    });
    return () => {
      active = false;
      unsub();
    };
  }, [desktop]);

  if (!desktop) {
    return (
      <div className="rounded-2xl border border-line bg-void p-4 text-xs text-mist">
        You are running THRYVEXA in Web Browser mode. Desktop native folders, local diagnostics logs, and
        auto-updater controls activate when launched from the THRYVEXA Desktop application.
      </div>
    );
  }

  const refreshInfo = async () => {
    const updated = await desktop.getInfo();
    setInfo(updated);
  };

  const handleOpenFolder = async () => {
    const chosen = await desktop.openFolderDialog(info?.activeWorkspacePath);
    if (!chosen) return;
    const res = await switchDesktopWorkspaceFolder(chosen);
    if (res.ok) {
      useIdeStore.setState({ tabs: [], activeTabPath: null });
      await Promise.all([useIdeStore.getState().loadTree(), useIdeStore.getState().loadStatus()]);
      toast.success(`Opened workspace: ${res.path}`);
      await refreshInfo();
    } else if (res.error) {
      toast.error(res.error);
    }
  };

  const handleCheckUpdates = async () => {
    setBusy("updates");
    try {
      const next = await desktop.checkForUpdates();
      setUpdateStatus(next);
      if (next.message) toast.info(next.message);
    } finally {
      setBusy(null);
    }
  };

  const handleDownloadUpdate = async () => {
    setBusy("download");
    try {
      const next = await desktop.downloadUpdate();
      setUpdateStatus(next);
    } finally {
      setBusy(null);
    }
  };

  const handleRestartBackend = async () => {
    setBusy("backend");
    try {
      const res = await desktop.restartBackend();
      if (res.ok) toast.success("Embedded desktop backend restarted cleanly.");
      else toast.error(res.error || "Failed restarting desktop backend.");
    } finally {
      setBusy(null);
    }
  };

  const handleClearCache = async () => {
    setBusy("cache");
    try {
      const res = await desktop.resetSafeCache();
      if (res.ok) toast.success(res.message);
      else toast.error(res.message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-sm font-semibold text-ink">Desktop Runtime &amp; Updates</h3>
        <p className="mt-1 text-xs text-mist">
          Manage your standalone THRYVEXA Desktop installation, local data directories, workspace history, and updates.
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="rounded-2xl border border-line bg-void p-4 text-xs">
          <div className="flex items-center gap-2 font-medium text-ink">
            <HardDrive className="size-4 text-accent" />
            Runtime &amp; Storage
          </div>
          {info ? (
            <dl className="mt-3 space-y-1.5 text-[11px] text-mist">
              <div>
                <dt className="inline font-semibold text-ink">Version:</dt>{" "}
                <dd className="inline">
                  v{info.version} ({info.platform}/{info.arch})
                </dd>
              </div>
              <div>
                <dt className="inline font-semibold text-ink">Mode:</dt>{" "}
                <dd className="inline">{info.packaged ? "Packaged Desktop" : "Local Desktop"}</dd>
              </div>
              <div>
                <dt className="inline font-semibold text-ink">Backend:</dt>{" "}
                <dd className="inline font-mono">{info.backendUrl || "Ready"}</dd>
              </div>
              <div className="truncate" title={info.userDataDir}>
                <dt className="inline font-semibold text-ink">App Data:</dt>{" "}
                <dd className="inline font-mono">{info.userDataDir}</dd>
              </div>
            </dl>
          ) : (
            <p className="mt-2 text-mist">Loading runtime details...</p>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void desktop.openLogsFolder()}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-panel px-2.5 text-[11px] font-medium text-ink hover:bg-raised"
            >
              <ExternalLink className="size-3.5" />
              Open Logs Folder
            </button>
            <button
              type="button"
              disabled={busy === "backend"}
              onClick={() => void handleRestartBackend()}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-panel px-2.5 text-[11px] font-medium text-ink hover:bg-raised disabled:opacity-60"
            >
              <RotateCcw className="size-3.5" />
              Restart Backend
            </button>
            <button
              type="button"
              disabled={busy === "cache"}
              onClick={() => void handleClearCache()}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-panel px-2.5 text-[11px] font-medium text-ink hover:bg-raised disabled:opacity-60"
            >
              <Trash2 className="size-3.5" />
              Clear Cache
            </button>
          </div>
        </div>

        <div className="rounded-2xl border border-line bg-void p-4 text-xs">
          <div className="flex items-center gap-2 font-medium text-ink">
            <Download className="size-4 text-sky-400" />
            Application Updates
          </div>
          <p className="mt-2 text-[11px] text-mist">
            {updateStatus.message ||
              "Updates download only when requested and preserve all projects and local database state."}
          </p>
          {typeof updateStatus.percent === "number" && updateStatus.state === "downloading" && (
            <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-panel">
              <div
                className="h-full bg-accent transition-all"
                style={{ width: `${Math.min(100, Math.max(0, updateStatus.percent))}%` }}
              />
            </div>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy === "updates"}
              onClick={() => void handleCheckUpdates()}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-panel px-3 text-[11px] font-medium text-ink hover:bg-raised disabled:opacity-60"
            >
              <RefreshCw className="size-3.5" />
              Check for Updates
            </button>
            {updateStatus.state === "available" && (
              <button
                type="button"
                disabled={busy === "download"}
                onClick={() => void handleDownloadUpdate()}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3 text-[11px] font-semibold text-void"
              >
                <Download className="size-3.5" />
                Download v{updateStatus.version}
              </button>
            )}
            {updateStatus.state === "downloaded" && (
              <button
                type="button"
                onClick={() => void desktop.installUpdateAndRestart()}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-emerald-500 px-3 text-[11px] font-semibold text-void"
              >
                Restart &amp; Install Update
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="rounded-2xl border border-line bg-void p-4 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="font-medium text-ink">Active &amp; Recent Desktop Workspaces</div>
          <button
            type="button"
            onClick={() => void handleOpenFolder()}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-accent/50 bg-accent/15 px-3 text-[11px] font-medium text-ink hover:bg-accent/25"
          >
            <FolderOpen className="size-3.5" />
            Open Folder...
          </button>
        </div>

        {info?.activeWorkspacePath && (
          <div className="mt-2.5 flex items-center justify-between gap-2 rounded-lg border border-line bg-panel px-3 py-2 font-mono text-[11px]">
            <span className="truncate">{info.activeWorkspacePath}</span>
            <button
              type="button"
              onClick={() => void desktop.revealInFolder(info.activeWorkspacePath)}
              className="shrink-0 font-sans text-accent hover:underline"
            >
              Reveal
            </button>
          </div>
        )}

        {info && info.recentWorkspaces.length > 0 && (
          <div className="mt-3 space-y-1.5">
            {info.recentWorkspaces.slice(0, 6).map((item) => (
              <div
                key={item.path}
                className="flex items-center justify-between gap-2 rounded-lg border border-line/70 px-3 py-1.5 text-[11px]"
              >
                <button
                  type="button"
                  onClick={() =>
                    void switchDesktopWorkspaceFolder(item.path).then(async (res) => {
                      if (res.ok) {
                        useIdeStore.setState({ tabs: [], activeTabPath: null });
                        await Promise.all([useIdeStore.getState().loadTree(), useIdeStore.getState().loadStatus()]);
                        await refreshInfo();
                      }
                    })
                  }
                  className="min-w-0 flex-1 truncate text-left text-ink hover:text-accent"
                  title={item.path}
                >
                  <span className="font-medium">{item.name}</span>{" "}
                  <span className="font-mono text-mist">{item.path}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void desktop.revealInFolder(item.path)}
                  className="shrink-0 text-mist hover:text-ink"
                >
                  Reveal
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
