import { useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Globe,
  Play,
  ShieldAlert,
  ShieldCheck,
  Terminal as TerminalIcon,
  Trash2,
  X,
} from "lucide-react";
import { useIdeStore, type BottomTab } from "@/lib/ide-store";
import { classifyCommand } from "@/modules/security/command-policy";
import { cn } from "@/lib/utils";

const TABS: { id: BottomTab; label: string }[] = [
  { id: "terminal", label: "Terminal" },
  { id: "output", label: "Output" },
  { id: "problems", label: "Problems" },
  { id: "tests", label: "Tests" },
  { id: "build", label: "Build" },
  { id: "network", label: "Network" },
];

export function BottomPanel() {
  const bottomTab = useIdeStore((s) => s.bottomTab);
  const setBottomTab = useIdeStore((s) => s.setBottomTab);
  const logs = useIdeStore((s) => s.logs);
  const clearLogs = useIdeStore((s) => s.clearLogs);
  const appendLog = useIdeStore((s) => s.appendLog);
  const diagnostics = useIdeStore((s) => s.diagnostics);
  const openFile = useIdeStore((s) => s.openFile);
  const ideStatus = useIdeStore((s) => s.ideStatus);
  const runnerExecuting = useIdeStore((s) => s.runnerExecuting);
  const executeTerminalCommand = useIdeStore((s) => s.executeTerminalCommand);
  const pendingApprovalCommand = useIdeStore((s) => s.pendingApprovalCommand);
  const clearPendingApprovalCommand = useIdeStore((s) => s.clearPendingApprovalCommand);

  const [cmdInput, setCmdInput] = useState("");
  const policyPreview = cmdInput.trim() ? classifyCommand(cmdInput) : null;

  const submitCommand = async () => {
    const raw = cmdInput.trim();
    if (!raw || runnerExecuting) return;
    const verdict = classifyCommand(raw);
    if (verdict.tier === "blocked") {
      appendLog({
        channel: "terminal",
        level: "error",
        text: `$ ${raw} -> [policy: blocked] ${verdict.reason}`,
      });
      setCmdInput("");
      return;
    }
    setCmdInput("");
    await executeTerminalCommand(raw, false);
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-panel">
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-line px-2">
        <div className="custom-scroll flex items-center gap-1 overflow-x-auto">
          {TABS.map((t) => {
            const count =
              t.id === "problems"
                ? diagnostics.length
                : t.id === "network"
                  ? logs.filter((l) => l.channel === "network").length
                  : 0;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setBottomTab(t.id)}
                className={cn(
                  "inline-flex h-7 shrink-0 items-center gap-1.5 rounded px-2.5 text-xs font-medium",
                  bottomTab === t.id ? "bg-raised text-ink" : "text-mist hover:text-ink",
                )}
              >
                {t.label}
                {count > 0 ? (
                  <span className="rounded bg-void px-1 font-mono text-[10px] text-mist">{count}</span>
                ) : null}
              </button>
            );
          })}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            disabled={runnerExecuting}
            onClick={() => void executeTerminalCommand("npm run typecheck", false)}
            className="hidden h-6 items-center gap-1 rounded border border-line bg-void px-2 text-[10px] text-mist hover:text-ink sm:inline-flex"
            title="Run TypeScript check via restricted workspace runner"
          >
            <Play className="size-2.5 text-accent" />
            Typecheck
          </button>
          {(bottomTab === "terminal" || bottomTab === "output" || bottomTab === "build" || bottomTab === "network") && (
            <button
              type="button"
              aria-label={`Clear ${bottomTab} logs`}
              onClick={() => clearLogs(bottomTab)}
              className="grid size-7 shrink-0 place-items-center rounded text-dim hover:bg-raised hover:text-ink"
              title="Clear channel"
            >
              <Trash2 className="size-3.5" />
            </button>
          )}
        </div>
      </div>

      <div className="custom-scroll min-h-0 flex-1 overflow-y-auto p-2.5 font-mono text-xs">
        {bottomTab === "terminal" ? (
          <div className="flex h-full min-h-0 flex-col justify-between gap-2">
            <div className="space-y-1">
              <div className="flex items-center gap-1.5 text-[11px] text-mist">
                <TerminalIcon className="size-3.5 text-accent" />
                <span>
                  Restricted Workspace Runner ({ideStatus?.hasDockerEnv ? "isolated container" : "scoped workspace policy active"}) · secrets stripped from child env.
                </span>
              </div>
              {logs
                .filter((l) => l.channel === "terminal")
                .map((l) => (
                  <pre
                    key={l.id}
                    className={cn(
                      "rounded px-2 py-1 font-mono text-[11px] whitespace-pre-wrap break-all",
                      l.level === "error"
                        ? "bg-danger/10 text-danger"
                        : l.level === "warn"
                          ? "bg-amber/10 text-amber"
                          : "text-ink",
                    )}
                  >
                    {l.text}
                  </pre>
                ))}
            </div>

            <div className="space-y-1.5 border-t border-line pt-2">
              {pendingApprovalCommand ? (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber/40 bg-amber/10 px-2.5 py-1.5 text-[11px]">
                  <span className="text-amber">Approve sensitive command: `{pendingApprovalCommand}`?</span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void executeTerminalCommand(pendingApprovalCommand, true)}
                      className="inline-flex h-6 items-center gap-1 rounded bg-ok px-2 text-[10px] font-medium text-black"
                    >
                      <ShieldCheck className="size-3" />
                      Approve Once
                    </button>
                    <button
                      type="button"
                      onClick={() => clearPendingApprovalCommand()}
                      className="inline-flex h-6 items-center gap-1 rounded border border-line px-2 text-[10px] text-mist hover:text-ink"
                    >
                      <X className="size-3" />
                      Cancel
                    </button>
                  </div>
                </div>
              ) : null}

              <form
                className="space-y-1.5"
                onSubmit={(e) => {
                  e.preventDefault();
                  void submitCommand();
                }}
              >
                {policyPreview ? (
                  <div className="flex items-center gap-2 text-[11px]">
                    <span
                      className={cn(
                        "rounded px-1.5 py-0.5 uppercase",
                        policyPreview.tier === "blocked"
                          ? "bg-danger/15 text-danger"
                          : policyPreview.tier === "approval_required"
                            ? "bg-amber/15 text-amber"
                            : "bg-ok/15 text-ok",
                      )}
                    >
                      {policyPreview.tier}
                    </span>
                    <span className="truncate text-mist">{policyPreview.reason}</span>
                  </div>
                ) : null}
                <div className="flex items-center gap-2 rounded-md border border-line bg-void px-2.5">
                  <span className="text-accent">$</span>
                  <input
                    value={cmdInput}
                    onChange={(e) => setCmdInput(e.target.value)}
                    placeholder="Test command safety classifier or execute safe command (e.g. git status --short, npm run typecheck)..."
                    className="h-8 min-w-0 flex-1 bg-transparent text-xs text-ink outline-none placeholder:text-dim"
                  />
                  <button
                    type="submit"
                    disabled={runnerExecuting || !cmdInput.trim()}
                    className="rounded bg-raised px-2 py-1 text-[11px] text-ink hover:bg-hover disabled:opacity-40"
                  >
                    {runnerExecuting ? "Running..." : "Run"}
                  </button>
                </div>
              </form>
            </div>
          </div>
        ) : bottomTab === "problems" ? (
          diagnostics.length === 0 ? (
            <div className="flex items-center gap-2 text-ok">
              <CheckCircle2 className="size-4" />
              <span>0 compiler or workspace problems reported in active IDE session.</span>
            </div>
          ) : (
            <div className="space-y-1">
              {diagnostics.map((d) => (
                <button
                  key={d.id}
                  type="button"
                  onClick={() => void openFile(d.file, d.line, d.column)}
                  className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-raised"
                >
                  {d.severity === "error" ? (
                    <ShieldAlert className="size-3.5 shrink-0 text-danger" />
                  ) : (
                    <AlertTriangle className="size-3.5 shrink-0 text-amber" />
                  )}
                  <span className="min-w-0 flex-1 truncate text-ink">{d.message}</span>
                  <span className="shrink-0 text-dim">
                    {d.file}:{d.line}
                  </span>
                </button>
              ))}
            </div>
          )
        ) : bottomTab === "tests" ? (
          <div className="space-y-2 text-mist">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-ink">Workspace Verification Suites (restricted local runner):</p>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={runnerExecuting}
                  onClick={() => {
                    setBottomTab("terminal");
                    void executeTerminalCommand("npm run typecheck", false);
                  }}
                  className="rounded border border-line bg-void px-2 py-1 text-[11px] text-ink hover:bg-raised disabled:opacity-40"
                >
                  Run Typecheck
                </button>
                <button
                  type="button"
                  disabled={runnerExecuting}
                  onClick={() => {
                    setBottomTab("terminal");
                    void executeTerminalCommand("npm run lint", false);
                  }}
                  className="rounded border border-line bg-void px-2 py-1 text-[11px] text-ink hover:bg-raised disabled:opacity-40"
                >
                  Run Lint
                </button>
              </div>
            </div>
            <ul className="space-y-1 pl-2">
              <li>• `npm test` — automated suites across auth, app-data, security, orchestrator, context, writer, runner, and PGLite migrations.</li>
              <li>• `npm run typecheck` — strict TypeScript check (`tsc --noEmit`).</li>
              <li>• `npm run lint` — ESLint flat config verification.</li>
            </ul>
          </div>
        ) : (
          <div className="space-y-1">
            {logs.filter((l) => l.channel === bottomTab).length === 0 ? (
              <div className="flex items-center gap-2 text-dim">
                <Globe className="size-3.5" />
                <span>No {bottomTab} events recorded yet in this session.</span>
              </div>
            ) : (
              logs
                .filter((l) => l.channel === bottomTab)
                .map((l) => (
                  <div
                    key={l.id}
                    className={cn(
                      "flex items-start justify-between gap-2 rounded px-2 py-1",
                      l.level === "error" ? "bg-danger/10 text-danger" : "text-mist",
                    )}
                  >
                    <span className="break-all whitespace-pre-wrap">{l.text}</span>
                    <span className="shrink-0 text-[10px] text-dim">
                      {new Date(l.timestamp).toLocaleTimeString()}
                    </span>
                  </div>
                ))
            )}
          </div>
        )}
      </div>
    </div>
  );
}
