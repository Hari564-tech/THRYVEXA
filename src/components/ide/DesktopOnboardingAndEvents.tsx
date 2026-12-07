import { useEffect, useState } from "react";
import { CheckCircle2, FolderOpen, Rocket, Server, Sparkles, X } from "lucide-react";
import { toast } from "sonner";
import {
  getNexusDesktop,
  switchDesktopWorkspaceFolder as bridgeSwitchFolder,
  useNexusDesktop,
  type DesktopAppInfo,
  type DesktopMenuCommand,
  type DesktopUpdateStatus,
} from "@/lib/desktop-bridge";
import { useIdeStore } from "@/lib/ide-store";
import { useTYC } from "@/lib/store";

async function switchDesktopWorkspaceFolder(folderPath: string, authenticated: boolean): Promise<boolean> {
  if (!authenticated) {
    const bridge = getNexusDesktop();
    if (!bridge) {
      toast.error("Desktop bridge unavailable.");
      return false;
    }
    const ipcRes = await bridge.setActiveWorkspace(folderPath);
    if (!ipcRes.ok) {
      toast.error(ipcRes.error || "Could not switch desktop folder.");
      return false;
    }
    toast.success(`Selected workspace: ${ipcRes.activeWorkspacePath}`);
    return true;
  }

  const res = await bridgeSwitchFolder(folderPath);
  if (!res.ok || !res.path) {
    toast.error(res.error || "Could not switch desktop folder.");
    return false;
  }
  useIdeStore.setState({ tabs: [], activeTabPath: null });
  await Promise.all([useIdeStore.getState().loadTree(), useIdeStore.getState().loadStatus()]);
  toast.success(`Opened workspace: ${res.path}`);
  return true;
}

export function DesktopOnboardingAndEvents({ authenticated = true }: { authenticated?: boolean }) {
  const desktop = useNexusDesktop();
  const [info, setInfo] = useState<DesktopAppInfo | null>(null);
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [ollamaOk, setOllamaOk] = useState<boolean | null>(null);
  const [checkingOllama, setCheckingOllama] = useState(false);
  const [updatePopup, setUpdatePopup] = useState<DesktopUpdateStatus | null>(null);
  const [dismissedUpdateVersion, setDismissedUpdateVersion] = useState<string | null>(null);

  const setSettingsOpen = useTYC((s) => s.setSettingsOpen);

  useEffect(() => {
    if (!desktop) return;
    let mounted = true;

    void desktop.getInfo().then(async (fetched) => {
      if (!mounted) return;
      setInfo(fetched);
      if (fetched.activeWorkspacePath && authenticated) {
        void Promise.all([useIdeStore.getState().loadTree(), useIdeStore.getState().loadStatus()]);
      }
      if (!fetched.onboardingCompleted) {
        setOnboardingOpen(true);
      }
    });

    const unsubCommand = desktop.onMenuCommand((cmd: DesktopMenuCommand) => {
      const ide = useIdeStore.getState();
      if (cmd.type === "open-folder") {
        void desktop.openFolderDialog().then((chosen) => {
          if (chosen) void switchDesktopWorkspaceFolder(chosen, authenticated);
        });
      } else if (cmd.type === "open-recent") {
        void switchDesktopWorkspaceFolder(cmd.path, authenticated);
      } else if (cmd.type === "open-settings") {
        setSettingsOpen(true);
      } else if (cmd.type === "open-onboarding") {
        setStep(1);
        setOnboardingOpen(true);
      } else if (cmd.type === "toggle-sidebar") {
        ide.setLeftExplorerOpen(!ide.leftExplorerOpen);
      } else if (cmd.type === "toggle-terminal") {
        ide.setBottomPanelOpen(!ide.bottomPanelOpen);
      } else if (cmd.type === "open-command-palette") {
        useTYC.getState().setCommandOpen(true);
      } else if (cmd.type === "check-updates") {
        setSettingsOpen(true);
      } else if (cmd.type === "open-about") {
        setOnboardingOpen(true);
      }
    });

    void desktop.getUpdateStatus().then((initialUpdate) => {
      if (!mounted) return;
      if (
        initialUpdate.state === "available" ||
        initialUpdate.state === "downloading" ||
        initialUpdate.state === "downloaded"
      ) {
        setUpdatePopup(initialUpdate);
      }
    });

    const unsubUpdate = desktop.onUpdateStatus((status: DesktopUpdateStatus) => {
      if (status.state === "available" || status.state === "downloading" || status.state === "downloaded") {
        setUpdatePopup(status);
        if (status.state === "available" && status.version) {
          setDismissedUpdateVersion((prev) => (prev === status.version ? prev : null));
        }
      }
      if (status.state === "available" && status.version) {
        toast.info(`System update available: THRYVEXA v${status.version}`, {
          description: "Click Update Now in the update prompt or open Settings -> Desktop & Updates.",
        });
      } else if (status.state === "downloaded") {
        toast.success(`THRYVEXA v${status.version ?? ""} ready to install`, {
          description: "Restart THRYVEXA to apply the update.",
        });
      }
    });

    return () => {
      mounted = false;
      unsubCommand();
      unsubUpdate();
    };
  }, [desktop, setSettingsOpen, authenticated]);

  const showUpdateModal = Boolean(
    updatePopup &&
      !onboardingOpen &&
      (updatePopup.state === "downloading" ||
        updatePopup.state === "downloaded" ||
        (updatePopup.state === "available" && updatePopup.version !== dismissedUpdateVersion)),
  );

  if (!desktop || (!onboardingOpen && !showUpdateModal)) return null;

  if (!onboardingOpen && showUpdateModal && updatePopup) {
    const targetVersion = updatePopup.version || "Latest Release";
    return (
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
        role="dialog"
        aria-modal="true"
        aria-label="THRYVEXA System Update Available"
      >
        <div className="tvx-dialog-enter w-full max-w-md rounded-2xl border border-lime-400/40 bg-panel p-6 text-ink shadow-2xl">
          <div className="flex items-start justify-between gap-3 border-b border-line pb-4">
            <div className="flex items-center gap-3">
              <div className="grid size-10 shrink-0 place-items-center rounded-xl bg-accent/15 text-accent">
                <Rocket className="size-5" />
              </div>
              <div>
                <h2 className="text-base font-semibold text-ink">System Update Available</h2>
                <p className="font-mono text-xs text-mist">
                  THRYVEXA v{targetVersion} {info?.version ? `(Current: v${info.version})` : ""}
                </p>
              </div>
            </div>
            {updatePopup.state === "available" ? (
              <button
                type="button"
                aria-label="Dismiss update reminder"
                onClick={() => setDismissedUpdateVersion(updatePopup.version ?? "dismissed")}
                className="grid size-8 place-items-center rounded-lg text-mist hover:bg-raised hover:text-ink"
              >
                <X className="size-4" />
              </button>
            ) : null}
          </div>

          <div className="mt-4 space-y-3 text-xs text-mist">
            <p className="leading-relaxed text-ink">
              {updatePopup.state === "downloaded"
                ? `THRYVEXA v${targetVersion} has finished downloading and is ready to install.`
                : updatePopup.state === "downloading"
                  ? `Downloading THRYVEXA v${targetVersion} from GitHub Releases...`
                  : `A newer release of THRYVEXA (v${targetVersion}) was published on GitHub. Update your desktop installation to receive the latest features and fixes.`}
            </p>
            {updatePopup.state === "downloading" ? (
              <div className="space-y-1.5">
                <div className="h-2 overflow-hidden rounded-full bg-void">
                  <div
                    className="h-full bg-accent transition-all"
                    style={{ width: `${Math.max(4, Math.min(100, updatePopup.percent ?? 0))}%` }}
                  />
                </div>
                <div className="text-right font-mono text-[11px] text-ink">
                  {updatePopup.percent ?? 0}% downloaded
                </div>
              </div>
            ) : null}
          </div>

          <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
            {updatePopup.state === "available" ? (
              <>
                <button
                  type="button"
                  onClick={() => setDismissedUpdateVersion(updatePopup.version ?? "dismissed")}
                  className="h-9 rounded-lg border border-line px-3 text-xs text-mist hover:bg-raised hover:text-ink"
                >
                  Remind Me Later
                </button>
                <button
                  type="button"
                  onClick={() => void desktop.downloadUpdate()}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-accent px-4 text-xs font-semibold text-accent-fg hover:opacity-90"
                >
                  <Rocket className="size-3.5" />
                  Download & Update Now
                </button>
              </>
            ) : null}
            {updatePopup.state === "downloaded" ? (
              <>
                <button
                  type="button"
                  onClick={() => setUpdatePopup(null)}
                  className="h-9 rounded-lg border border-line px-3 text-xs text-mist hover:bg-raised hover:text-ink"
                >
                  Install on Quit
                </button>
                <button
                  type="button"
                  onClick={() => void desktop.installUpdateAndRestart()}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-accent px-4 text-xs font-semibold text-accent-fg hover:opacity-90"
                >
                  <CheckCircle2 className="size-3.5" />
                  Restart & Install Update
                </button>
              </>
            ) : null}
          </div>
        </div>
      </div>
    );
  }

  if (!onboardingOpen) return null;

  const completeOnboarding = async () => {
    await desktop.setOnboardingCompleted(true);
    setOnboardingOpen(false);
  };

  const handleChooseWorkspace = async () => {
    const chosen = await desktop.openFolderDialog(info?.activeWorkspacePath);
    if (!chosen) return;
    const ok = await switchDesktopWorkspaceFolder(chosen, authenticated);
    if (ok) {
      const updated = await desktop.getInfo();
      setInfo(updated);
    }
  };

  const testLocalOllama = async () => {
    setCheckingOllama(true);
    try {
      const res = await fetch("/api/ollama?action=status");
      const data = (await res.json()) as { reachable?: boolean };
      setOllamaOk(Boolean(data.reachable));
      if (data.reachable) toast.success("Local Ollama runtime detected.");
      else toast.info("Ollama not running locally yet — cloud providers or BYOK are ready.");
    } catch {
      setOllamaOk(false);
    } finally {
      setCheckingOllama(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="Welcome to THRYVEXA"
    >
      <div className="tvx-dialog-enter w-full max-w-xl rounded-2xl border border-line bg-panel p-6 text-ink shadow-2xl">
        <div className="mb-4 overflow-hidden rounded-xl border border-lime-400/25 bg-black shadow-lg">
          <div className="thryvexa-reveal relative mx-auto max-w-sm px-4 py-3">
            <img
              src="/thryvexa-logo.jpg"
              alt="THRYVEXA — Powered by Traya Yukti Core"
              className="block h-auto w-full rounded-lg object-contain"
            />
            <div
              className="thryvexa-sheen-overlay pointer-events-none absolute inset-0"
              style={{
                background:
                  "linear-gradient(112deg, transparent 32%, rgba(184,255,0,0.22) 48%, rgba(255,255,255,0.28) 51%, transparent 66%)",
              }}
            />
          </div>
        </div>

        <div className="flex items-start justify-between gap-4 border-b border-line pb-4">
          <div className="flex items-center gap-3">
            <div className="grid size-10 place-items-center rounded-xl border border-accent/40 bg-accent/10 text-accent">
              <Sparkles className="size-5" />
            </div>
            <div>
              <h2 className="text-base font-bold tracking-wider uppercase" style={{ fontFamily: "var(--font-display)" }}>
                Welcome to THRYVEXA
              </h2>
              <p className="text-xs text-mist">
                Build Beyond Limits. · Powered by Traya Yukti Core {info ? `· v${info.version}` : ""}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void completeOnboarding()}
            className="grid size-8 place-items-center rounded-lg text-mist hover:bg-raised hover:text-ink"
            aria-label="Skip desktop welcome"
            title="Skip"
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="my-4 flex items-center gap-2 text-xs">
          {[
            { id: 1, label: "1. Runtime" },
            { id: 2, label: "2. Workspace" },
            { id: 3, label: "3. AI Models" },
          ].map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setStep(item.id as 1 | 2 | 3)}
              className={
                step === item.id
                  ? "rounded-lg border border-accent/50 bg-accent/15 px-3 py-1.5 font-medium text-ink"
                  : "rounded-lg border border-line bg-void px-3 py-1.5 text-mist hover:text-ink"
              }
            >
              {item.label}
            </button>
          ))}
        </div>

        {step === 1 && (
          <div className="space-y-3 rounded-xl border border-line bg-void p-4 text-xs leading-relaxed text-mist">
            <div className="flex items-center gap-2 text-sm font-medium text-ink">
              <CheckCircle2 className="size-4 text-emerald-400" />
              Everything runs automatically in the background
            </div>
            <p>
              THRYVEXA manages its own local Node backend, embedded PostgreSQL database (PGLite), session store,
              and 15 autonomous development agents without requiring manual terminals or servers.
            </p>
            {info && (
              <div className="rounded-lg border border-line bg-panel px-3 py-2 font-mono text-[11px] text-ink">
                <div>Data directory: {info.userDataDir}</div>
                <div>Local backend: {info.backendUrl}</div>
              </div>
            )}
          </div>
        )}

        {step === 2 && (
          <div className="space-y-3 rounded-xl border border-line bg-void p-4 text-xs">
            <div className="flex items-center gap-2 text-sm font-medium text-ink">
              <FolderOpen className="size-4 text-accent" />
              Choose Your Local Project Folder
            </div>
            <p className="text-mist">
              Open an existing folder on your computer or start inside the managed starter workspace.
            </p>
            <div className="rounded-lg border border-line bg-panel px-3 py-2 font-mono text-[11px] text-ink">
              Active: {info?.activeWorkspacePath || "Loading..."}
            </div>
            <button
              type="button"
              onClick={() => void handleChooseWorkspace()}
              className="inline-flex h-9 items-center gap-2 rounded-lg border border-accent/50 bg-accent/15 px-3 text-xs font-medium text-ink hover:bg-accent/25"
            >
              <FolderOpen className="size-3.5" />
              Choose Workspace Folder...
            </button>
          </div>
        )}

        {step === 3 && (
          <div className="space-y-3 rounded-xl border border-line bg-void p-4 text-xs">
            <div className="flex items-center gap-2 text-sm font-medium text-ink">
              <Server className="size-4 text-sky-400" />
              Local Ollama &amp; Cloud API Keys
            </div>
            <p className="text-mist">
              Run completely offline with Ollama, or configure OpenRouter BYOK, Groq, or Gemini inside Settings.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void testLocalOllama()}
                disabled={checkingOllama}
                className="inline-flex h-9 items-center gap-2 rounded-lg border border-line bg-panel px-3 text-xs font-medium text-ink hover:bg-raised disabled:opacity-60"
              >
                {checkingOllama ? "Testing Ollama..." : "Test Local Ollama"}
              </button>
              <button
                type="button"
                onClick={() => {
                  void completeOnboarding().then(() => setSettingsOpen(true));
                }}
                className="inline-flex h-9 items-center gap-2 rounded-lg border border-line bg-panel px-3 text-xs font-medium text-ink hover:bg-raised"
              >
                Open Provider Settings
              </button>
              {ollamaOk === true && <span className="text-emerald-400">Ollama connected cleanly</span>}
              {ollamaOk === false && <span className="text-amber-300">Ollama not active yet (optional)</span>}
            </div>
          </div>
        )}

        <div className="mt-5 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => void completeOnboarding()}
            className="text-xs text-mist hover:text-ink"
          >
            Skip tour
          </button>
          <div className="flex items-center gap-2">
            {step < 3 ? (
              <button
                type="button"
                onClick={() => setStep((step + 1) as 2 | 3)}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-accent px-4 text-xs font-semibold text-void hover:opacity-90"
              >
                Next
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void completeOnboarding()}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-accent px-4 text-xs font-semibold text-void hover:opacity-90"
              >
                <Rocket className="size-3.5" />
                Start Building
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
