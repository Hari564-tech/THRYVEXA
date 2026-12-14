import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ExternalLink,
  Eye,
  FilePlus2,
  KeyRound,
  Monitor,
  Play,
  RefreshCw,
  RotateCcw,
  Server,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Square,
  Tablet,
  Workflow,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { findBot } from "@/lib/bots";
import { useCrew } from "@/lib/crew-store";
import { useIdeStore, type IntelligenceSubTab } from "@/lib/ide-store";
import { regenerateLast, sendPrompt, stopGeneration } from "@/lib/send-prompt";
import { useTYC } from "@/lib/store";
import { cn } from "@/lib/utils";
import { SPECIALIZED_AGENTS } from "@/modules/agents/catalog";
import { Markdown } from "../markdown";
import { ThinkingTrace } from "../ThinkingTrace";
import { NexusChatComposer } from "./NexusChatComposer";

function extractTaggedFileBlocks(markdownText: string): Array<{ path: string; content: string }> {
  const results: Array<{ path: string; content: string }> = [];
  const regex = /```[a-zA-Z0-9_-]*:([^\s`\r\n]+)\r?\n([\s\S]*?)```/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(markdownText)) !== null) {
    const cleanPath = match[1]?.trim().replace(/^\/+/, "");
    const content = match[2] ?? "";
    if (cleanPath && !cleanPath.includes("..") && results.length < 12) {
      results.push({ path: cleanPath, content });
    }
  }
  return results;
}

const SUB_TABS: { id: IntelligenceSubTab; label: string }[] = [
  { id: "chat", label: "Chat" },
  { id: "plan", label: "Plan" },
  { id: "activity", label: "Activity" },
  { id: "approvals", label: "Approvals" },
  { id: "history", label: "History" },
];

export function RightIntelligencePanel() {
  const rightTab = useIdeStore((s) => s.rightTab);
  const setRightTab = useIdeStore((s) => s.setRightTab);
  const intelligenceTab = useIdeStore((s) => s.intelligenceTab);
  const setIntelligenceTab = useIdeStore((s) => s.setIntelligenceTab);
  const previewDevice = useIdeStore((s) => s.previewDevice);
  const setPreviewDevice = useIdeStore((s) => s.setPreviewDevice);
  const previewUrl = useIdeStore((s) => s.previewUrl);
  const setPreviewUrl = useIdeStore((s) => s.setPreviewUrl);
  const logs = useIdeStore((s) => s.logs);
  const activeRun = useIdeStore((s) => s.activeRun);
  const runTasks = useIdeStore((s) => s.runTasks);
  const runEvents = useIdeStore((s) => s.runEvents);
  const runVerification = useIdeStore((s) => s.runVerification);
  const runsHistory = useIdeStore((s) => s.runsHistory);
  const orchestrating = useIdeStore((s) => s.orchestrating);
  const orchestrationError = useIdeStore((s) => s.orchestrationError);
  const loadRuns = useIdeStore((s) => s.loadRuns);
  const selectRun = useIdeStore((s) => s.selectRun);
  const launchAutonomousRun = useIdeStore((s) => s.launchAutonomousRun);
  const decideRunApproval = useIdeStore((s) => s.decideRunApproval);
  const cancelAutonomousRun = useIdeStore((s) => s.cancelAutonomousRun);
  const openSettingsSection = useTYC((s) => s.openSettingsSection);
  const { user } = useCurrentUserState();

  const applyCodeBlocksToWorkspace = async (blocks: Array<{ path: string; content: string }>) => {
    let applied = 0;
    for (const blk of blocks) {
      try {
        const res = await fetch("/api/ide-files", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action: "write", path: blk.path, content: blk.content }),
        });
        if (res.ok) applied += 1;
      } catch {
        /* ignore single block error */
      }
    }
    if (applied > 0) {
      await Promise.all([useIdeStore.getState().loadTree(), useIdeStore.getState().loadStatus()]);
      toast.success(`Applied ${applied} file(s) to workspace`);
    } else {
      toast.error("Could not write file(s) to workspace");
    }
  };

  const [goalInput, setGoalInput] = useState("");
  useEffect(() => {
    if (user && !user.isDevFallback) {
      void loadRuns();
    }
  }, [user, loadRuns]);

  const previewHtml = useTYC((s) => s.previewHtml);
  const previewTitle = useTYC((s) => s.previewTitle);
  const conversations = useTYC((s) => s.conversations);
  const activeId = useTYC((s) => s.activeId);
  const selectConversation = useTYC((s) => s.selectConversation);
  const isThinking = useTYC((s) => s.isThinking);
  const thinkingPhase = useTYC((s) => s.thinkingPhase);
  const activeBot = useTYC((s) => s.activeBot);

  const crewProjects = useCrew((s) => s.projects);
  const crewActiveId = useCrew((s) => s.activeId);
  const crewRunning = useCrew((s) => s.running);
  const crewPhase = useCrew((s) => s.phase);

  const [urlInput, setUrlInput] = useState(previewUrl);
  const [frameKey, setFrameKey] = useState(0);

  const activeConvo = conversations.find((c) => c.id === activeId) ?? conversations[0];
  const activeCrew = crewProjects.find((p) => p.id === crewActiveId) ?? crewProjects[0];

  return (
    <div className="flex h-full min-h-0 flex-col bg-panel">
      {/* Top Dock Switcher */}
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-line px-2">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setRightTab("intelligence")}
            className={cn(
              "inline-flex h-7 items-center gap-1.5 rounded px-2.5 text-xs font-medium",
              rightTab === "intelligence" ? "bg-raised text-ink" : "text-mist hover:text-ink",
            )}
          >
            <Sparkles className="size-3.5 text-violet" />
            Intelligence
          </button>
          <button
            type="button"
            onClick={() => setRightTab("preview")}
            className={cn(
              "inline-flex h-7 items-center gap-1.5 rounded px-2.5 text-xs font-medium",
              rightTab === "preview" ? "bg-raised text-ink" : "text-mist hover:text-ink",
            )}
          >
            <Eye className="size-3.5 text-accent" />
            Preview
          </button>
        </div>

        <span className="font-mono text-[10px] text-dim">
          {crewRunning ? crewPhase || "Crew active" : isThinking ? thinkingPhase : "Supervisor ready"}
        </span>
      </div>

      {rightTab === "intelligence" ? (
        <div className="flex min-h-0 flex-1 flex-col">
          {/* Sub-Tabs */}
          <div className="custom-scroll flex shrink-0 gap-1 overflow-x-auto border-b border-line px-2 py-1.5">
            {SUB_TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setIntelligenceTab(t.id)}
                className={cn(
                  "h-6 shrink-0 rounded px-2 text-[11px] font-medium",
                  intelligenceTab === t.id ? "bg-raised text-ink" : "text-mist hover:text-ink",
                )}
              >
                {t.label}
              </button>
            ))}
          </div>

          {intelligenceTab === "chat" ? (
            <>
              <div className="custom-scroll min-h-0 flex-1 space-y-4 overflow-y-auto p-3">
                {!activeConvo || activeConvo.messages.length === 0 ? (
                  <div className="space-y-2 rounded-xl border border-line bg-void p-3">
                    <div className="flex items-center gap-2 text-xs font-medium text-ink">
                      <Sparkles className="size-3.5 text-violet" />
                      <span>{findBot(activeBot).name} · Antigravity Workspace Agent</span>
                    </div>
                    <p className="text-xs leading-relaxed text-mist">
                      Reads your entire active folder automatically, searches across files, edits code directly on disk,
                      reloads open editor tabs, and runs typecheck/test verification. Use <strong>Ask/Plan</strong> for
                      read-only inspection or <strong>Agent/Build/Debug</strong> for direct code edits.
                    </p>
                    <button
                      type="button"
                      onClick={() => useTYC.getState().setView("command")}
                      className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-accent/40 bg-accent/10 px-2.5 text-[11px] font-medium text-accent hover:bg-accent/20"
                    >
                      <Workflow className="size-3.5" />
                      Open Engineering Command Centre
                    </button>
                  </div>
                ) : (
                  activeConvo.messages.map((m, idx) => {
                    const isLastAssistant =
                      m.role === "assistant" && idx === activeConvo.messages.length - 1 && !m.streaming && !isThinking;
                    const taggedBlocks = !m.streaming && m.content ? extractTaggedFileBlocks(m.content) : [];
                    return (
                      <div key={m.id} className="space-y-1.5">
                        <div className="flex items-center justify-between text-[11px] text-dim">
                          <span className="font-medium text-mist">
                            {m.role === "user" ? "You" : findBot(activeConvo.botId ?? activeBot).name}
                          </span>
                          <div className="flex items-center gap-2">
                            {isLastAssistant ? (
                              <button
                                type="button"
                                onClick={() => void regenerateLast()}
                                title="Regenerate response"
                                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-mist hover:bg-raised hover:text-ink"
                              >
                                <RotateCcw className="size-2.5" />
                                Retry
                              </button>
                            ) : null}
                            <span>{new Date(m.createdAt).toLocaleTimeString()}</span>
                          </div>
                        </div>
                        {m.role === "user" ? (
                          <div className="rounded-xl border border-line/60 bg-raised px-3 py-2 text-xs leading-relaxed text-ink whitespace-pre-wrap">
                            {m.content}
                          </div>
                        ) : (
                          <div className="space-y-1.5 text-xs">
                            {m.streaming ? (
                              <div className="inline-flex items-center gap-1.5 rounded-full border border-accent/30 bg-accent/10 px-2 py-0.5 font-mono text-[10px] text-accent">
                                <span className="size-1.5 animate-pulse rounded-full bg-accent" />
                                <span>{thinkingPhase || "Streaming response"}</span>
                              </div>
                            ) : null}
                            {m.error ? (
                              <div className="rounded-xl border border-danger/35 bg-danger/10 p-2.5 text-[11px] text-ink">
                                <div className="flex items-start gap-1.5">
                                  <AlertCircle className="mt-0.5 size-3.5 shrink-0 text-danger" />
                                  <div className="min-w-0 flex-1 space-y-2">
                                    <p className="font-medium">{m.error}</p>
                                    <div className="flex flex-wrap gap-1">
                                      <button
                                        type="button"
                                        onClick={() => openSettingsSection("api-keys")}
                                        className="inline-flex h-6 items-center gap-1 rounded bg-accent px-2 text-[10px] font-medium text-accent-fg"
                                      >
                                        <KeyRound className="size-2.5" />
                                        Connect OpenRouter
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => openSettingsSection("ollama")}
                                        className="inline-flex h-6 items-center gap-1 rounded border border-line bg-panel px-2 text-[10px] text-ink"
                                      >
                                        <Server className="size-2.5 text-accent" />
                                        Connect Ollama
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => openSettingsSection("providers")}
                                        className="inline-flex h-6 items-center gap-1 rounded border border-line bg-panel px-2 text-[10px] text-mist"
                                      >
                                        <Settings className="size-2.5" />
                                        Model Settings
                                      </button>
                                    </div>
                                  </div>
                                </div>
                              </div>
                            ) : null}
                            <ThinkingTrace
                              reasoning={m.reasoning}
                              streaming={Boolean(m.streaming)}
                              durationMs={m.reasoningMs}
                              phase={thinkingPhase}
                            />
                            {m.agentSteps && m.agentSteps.length > 0 ? (
                              <div className="space-y-1 rounded-xl border border-line/80 bg-void/80 p-2">
                                <div className="flex items-center justify-between text-[10px] font-mono text-dim uppercase">
                                  <span>Workspace Agent Actions ({m.agentSteps.length})</span>
                                  {m.changedFiles && m.changedFiles.length > 0 ? (
                                    <span className="text-ok">
                                      {m.changedFiles.length} file{m.changedFiles.length === 1 ? "" : "s"} updated on disk
                                    </span>
                                  ) : null}
                                </div>
                                <div className="space-y-1">
                                  {m.agentSteps.map((step) => (
                                    <div
                                      key={step.id}
                                      className="flex items-center justify-between gap-2 rounded-md border border-line/50 bg-panel px-2 py-1 text-[11px]"
                                    >
                                      <span
                                        className={cn(
                                          "min-w-0 flex-1 truncate",
                                          step.status === "error" ? "text-danger" : "text-ink",
                                        )}
                                        title={step.summary}
                                      >
                                        <span className="mr-1.5 font-mono text-[10px] text-accent">
                                          [{step.tool}]
                                        </span>
                                        {step.summary}
                                      </span>
                                      {step.path && step.path !== "." ? (
                                        <button
                                          type="button"
                                          onClick={() => void useIdeStore.getState().openFile(step.path!)}
                                          className="shrink-0 rounded border border-line bg-void px-1.5 py-0.5 font-mono text-[10px] text-mist hover:border-accent/40 hover:text-ink"
                                        >
                                          Open
                                        </button>
                                      ) : null}
                                    </div>
                                  ))}
                                </div>
                              </div>
                            ) : null}
                            {m.content ? <Markdown content={m.content} caret={Boolean(m.streaming)} /> : m.streaming ? <Markdown content="…" caret /> : null}
                            {taggedBlocks.length > 0 ? (
                              <button
                                type="button"
                                onClick={() => void applyCodeBlocksToWorkspace(taggedBlocks)}
                                className="inline-flex h-7 items-center gap-1.5 rounded-md border border-accent/40 bg-accent/10 px-2.5 text-[11px] font-medium text-accent hover:bg-accent/20"
                              >
                                <FilePlus2 className="size-3.5" />
                                Apply {taggedBlocks.length} file(s) to workspace
                              </button>
                            ) : null}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>

              <div className="shrink-0 border-t border-line p-2.5">
                <NexusChatComposer
                  compact
                  isStreaming={isThinking || orchestrating}
                  onStop={() => stopGeneration()}
                  onSend={async ({ text, chatMode, agentId, attachments }) => {
                    await sendPrompt(text, {
                      chatMode,
                      agentId,
                      attachments,
                      workspaceAgent: true,
                    });
                  }}
                />
              </div>
            </>
          ) : intelligenceTab === "plan" ? (
            <div className="custom-scroll min-h-0 flex-1 space-y-3 overflow-y-auto p-3 text-xs">
              {user && !user.isDevFallback ? (
                <form
                  className="space-y-2 rounded-xl border border-line bg-void p-2.5"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!goalInput.trim()) return;
                    const q = goalInput;
                    setGoalInput("");
                    void launchAutonomousRun(q, useTYC.getState().model);
                  }}
                >
                  <div className="flex items-center justify-between text-[11px] text-mist">
                    <span className="font-medium text-ink">Supervisor Multi-Agent DAG</span>
                    {activeRun ? (
                      <span className="rounded bg-raised px-1.5 py-0.5 font-mono text-[10px] text-accent uppercase">
                        {activeRun.status}
                      </span>
                    ) : null}
                  </div>
                  <textarea
                    rows={2}
                    value={goalInput}
                    onChange={(e) => setGoalInput(e.target.value)}
                    placeholder="Assign autonomous build/debug/audit goal to the 15-agent DAG..."
                    className="w-full resize-none rounded-lg border border-line bg-panel px-2.5 py-1.5 text-xs text-ink outline-none placeholder:text-dim focus:border-accent"
                  />
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="submit"
                      disabled={orchestrating || !goalInput.trim()}
                      className="inline-flex h-7 items-center gap-1.5 rounded-md bg-accent px-3 text-[11px] font-medium text-accent-fg disabled:opacity-40"
                    >
                      <Play className="size-3" />
                      {orchestrating ? "Executing DAG..." : "Run 15-Agent DAG"}
                    </button>
                    {orchestrating && activeRun ? (
                      <button
                        type="button"
                        onClick={() => void cancelAutonomousRun(activeRun.id)}
                        className="inline-flex h-7 items-center gap-1 rounded-md border border-danger/40 bg-danger/10 px-2.5 text-[11px] text-danger"
                      >
                        <Square className="size-3" />
                        Cancel
                      </button>
                    ) : null}
                  </div>
                </form>
              ) : (
                <div className="space-y-2 rounded-xl border border-line bg-void p-3">
                  <div className="font-medium text-ink">15-Agent Server DAG Orchestrator</div>
                  <p className="text-mist">
                    Sign in to persist and stream autonomous multi-agent execution runs in PostgreSQL/PGLite.
                  </p>
                  <Link
                    to="/login"
                    className="inline-flex h-7 items-center rounded-md bg-accent px-3 text-[11px] font-medium text-accent-fg"
                  >
                    Sign in to Run Agents
                  </Link>
                </div>
              )}

              {orchestrationError ? (
                <div className="rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-[11px] text-danger">
                  {orchestrationError}
                </div>
              ) : null}

              {activeRun && runTasks.length > 0 ? (
                <div className="space-y-2">
                  <div className="flex items-center justify-between rounded-lg border border-line bg-panel px-3 py-2 text-[11px] text-mist">
                    <span>
                      Tasks: {runVerification ? `${runVerification.verified + runVerification.generated}/${runVerification.total}` : runTasks.length}
                    </span>
                    <span className="font-mono">
                      {activeRun.usedTokens} tok · ${activeRun.estimatedCostUsd.toFixed(4)}
                    </span>
                  </div>
                  <ul className="space-y-1.5">
                    {runTasks.map((t) => (
                      <li key={t.id} className="rounded-lg border border-line bg-void p-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-ink">{t.title}</span>
                          <span
                            className={cn(
                              "shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] uppercase",
                              t.status === "completed" || t.status === "verified"
                                ? "bg-ok/15 text-ok"
                                : t.status === "awaiting_approval"
                                  ? "bg-amber/15 text-amber"
                                  : t.status === "failed"
                                    ? "bg-danger/15 text-danger"
                                    : t.status === "running"
                                      ? "bg-accent/15 text-accent"
                                      : "bg-raised text-mist",
                            )}
                          >
                            {t.status}
                          </span>
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-2 font-mono text-[10px] text-dim">
                          <span className="text-violet">@{t.assignedAgent}</span>
                          <span>stage: {t.verificationStage}</span>
                          {t.dependsOn.length > 0 ? <span>deps: {t.dependsOn.length}</span> : null}
                        </div>
                        {t.resultSummary ? (
                          <p className="mt-1.5 line-clamp-3 text-[11px] text-mist whitespace-pre-wrap">
                            {t.resultSummary}
                          </p>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : activeCrew && activeCrew.tasks.length > 0 ? (
                <ul className="space-y-1.5">
                  {activeCrew.tasks.map((t) => (
                    <li key={t.id} className="flex items-center justify-between rounded-lg border border-line bg-void px-3 py-2">
                      <span className="min-w-0 truncate text-ink">{t.title}</span>
                      <span className="ml-2 shrink-0 rounded bg-raised px-1.5 py-0.5 font-mono text-[10px] text-mist uppercase">
                        {t.status}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <ul className="space-y-1.5">
                  {SPECIALIZED_AGENTS.slice(0, 6).map((agent) => (
                    <li key={agent.id} className="rounded-lg border border-line bg-void px-3 py-2">
                      <div className="flex items-center justify-between">
                        <span className="font-medium text-ink">{agent.name}</span>
                        <span className="font-mono text-[10px] text-dim">{agent.defaultRoutingMode}</span>
                      </div>
                      <p className="mt-0.5 text-[11px] text-mist">{agent.role}</p>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : intelligenceTab === "activity" ? (
            <div className="custom-scroll min-h-0 flex-1 space-y-2 overflow-y-auto p-3 text-xs">
              {runEvents.length > 0 ? (
                runEvents.map((ev) => (
                  <div key={ev.id} className="rounded-lg border border-line bg-void p-2.5">
                    <div className="flex items-center justify-between font-mono text-[10px] text-dim">
                      <span className="text-accent uppercase">
                        {ev.agentId} · {ev.eventType}
                      </span>
                      <span>{new Date(ev.createdAt).toLocaleTimeString()}</span>
                    </div>
                    <p className="mt-1 text-mist whitespace-pre-wrap">{ev.summary}</p>
                  </div>
                ))
              ) : activeCrew?.turns.length ? (
                activeCrew.turns.slice(-12).map((turn) => (
                  <div key={turn.id} className="rounded-lg border border-line bg-void p-2.5">
                    <div className="flex items-center justify-between font-mono text-[10px] text-dim">
                      <span className="text-accent uppercase">{turn.author}</span>
                      <span>{new Date(turn.createdAt).toLocaleTimeString()}</span>
                    </div>
                    <p className="mt-1 line-clamp-4 text-mist whitespace-pre-wrap">{turn.content}</p>
                  </div>
                ))
              ) : (
                <p className="text-mist">No orchestration or crew execution events recorded yet.</p>
              )}
            </div>
          ) : intelligenceTab === "approvals" ? (
            <div className="custom-scroll min-h-0 flex-1 space-y-2 overflow-y-auto p-3 text-xs">
              {activeRun && runTasks.some((t) => t.status === "awaiting_approval") ? (
                runTasks
                  .filter((t) => t.status === "awaiting_approval")
                  .map((t) => (
                    <div key={t.id} className="space-y-2 rounded-xl border border-amber/40 bg-amber/5 p-3">
                      <div className="flex items-center gap-2 font-medium text-amber">
                        <ShieldAlert className="size-4 shrink-0" />
                        <span>Approval Required · @{t.assignedAgent}</span>
                      </div>
                      <div className="font-medium text-ink">{t.title}</div>
                      <p className="text-[11px] text-mist">{t.description}</p>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={orchestrating}
                          onClick={() => void decideRunApproval(activeRun.id, t.id, true)}
                          className="inline-flex h-7 items-center gap-1 rounded bg-ok px-2.5 text-[11px] font-medium text-black disabled:opacity-50"
                        >
                          <Check className="size-3" />
                          Approve & Resume
                        </button>
                        <button
                          type="button"
                          disabled={orchestrating}
                          onClick={() => void decideRunApproval(activeRun.id, t.id, false)}
                          className="inline-flex h-7 items-center gap-1 rounded border border-danger/40 px-2.5 text-[11px] text-danger disabled:opacity-50"
                        >
                          <XCircle className="size-3" />
                          Reject
                        </button>
                      </div>
                    </div>
                  ))
              ) : (
                <div className="rounded-lg border border-line bg-void p-3">
                  <div className="flex items-center gap-2 font-medium text-ink">
                    <ShieldCheck className="size-4 text-ok" />
                    <span>Approval Guard Active</span>
                  </div>
                  <p className="mt-1 leading-relaxed text-mist">
                    Zero pending approval requests right now. Protected file writes, package installs, git pushes, and deployments pause here for explicit consent.
                  </p>
                </div>
              )}
            </div>
          ) : (
            <div className="custom-scroll min-h-0 flex-1 space-y-2 overflow-y-auto p-3 text-xs">
              {runsHistory.length > 0 ? (
                <div className="space-y-1.5">
                  <div className="px-1 font-mono text-[10px] text-dim uppercase">Autonomous DAG Runs</div>
                  {runsHistory.map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() => {
                        void selectRun(r.id);
                        setIntelligenceTab("plan");
                      }}
                      className={cn(
                        "block w-full rounded-lg border px-3 py-2 text-left transition-colors",
                        r.id === activeRun?.id ? "border-accent/40 bg-raised" : "border-line bg-void hover:bg-raised",
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-medium text-ink">{r.userInstruction}</span>
                        <span className="shrink-0 font-mono text-[10px] text-accent uppercase">{r.status}</span>
                      </div>
                      <div className="mt-0.5 font-mono text-[10px] text-dim">
                        {r.usedTokens} tok · {new Date(r.startedAt).toLocaleTimeString()}
                      </div>
                    </button>
                  ))}
                </div>
              ) : null}
              {conversations.length === 0 && runsHistory.length === 0 ? (
                <p className="text-mist">No previous threads or orchestration runs saved yet.</p>
              ) : (
                conversations.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => {
                      selectConversation(c.id);
                      useTYC.getState().setView("ide");
                      setIntelligenceTab("chat");
                    }}
                    className={cn(
                      "block w-full rounded-lg border px-3 py-2 text-left transition-colors",
                      c.id === activeConvo?.id
                        ? "border-accent/40 bg-raised"
                        : "border-line bg-void hover:bg-raised",
                    )}
                  >
                    <div className="flex items-center justify-between">
                      <span className="truncate font-medium text-ink">{c.title}</span>
                      <span className="font-mono text-[10px] text-dim">{c.messages.length} msgs</span>
                    </div>
                    <p className="mt-0.5 truncate text-[11px] text-mist">{c.preview}</p>
                  </button>
                ))
              )}
            </div>
          )}
        </div>
      ) : (
        /* Live Browser Preview & Automated Playwright QA Tab */
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-line p-2">
            <form
              className="flex min-w-0 flex-1 items-center gap-1"
              onSubmit={(e) => {
                e.preventDefault();
                setPreviewUrl(urlInput.trim());
                setFrameKey((k) => k + 1);
              }}
            >
              <input
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                placeholder={previewHtml ? `srcDoc: ${previewTitle}` : "Preview URL (e.g. / or http://127.0.0.1:8080)"}
                className="h-7 min-w-0 flex-1 rounded border border-line bg-void px-2 font-mono text-[11px] text-ink outline-none placeholder:text-dim focus:border-accent"
              />
            </form>
            <button
              type="button"
              disabled={useIdeStore.getState().browserQaRunning}
              onClick={() => {
                const targetUrl = urlInput.trim() || previewUrl || (previewHtml ? "" : `${window.location.origin}/`);
                void useIdeStore.getState().runBrowserQaCheck({
                  url: targetUrl || undefined,
                  srcDoc: !targetUrl ? previewHtml || undefined : undefined,
                });
              }}
              className="inline-flex h-7 shrink-0 items-center gap-1 rounded border border-accent/40 bg-accent/15 px-2 font-mono text-[10px] font-medium text-ink transition-colors hover:bg-accent/25 disabled:opacity-50"
            >
              <CheckCircle2 className="size-3 text-accent" />
              {useIdeStore.getState().browserQaRunning ? "Auditing..." : "Run QA"}
            </button>
            <button
              type="button"
              aria-label="Refresh preview"
              onClick={() => setFrameKey((k) => k + 1)}
              className="grid size-7 shrink-0 place-items-center rounded border border-line bg-void text-mist hover:text-ink"
            >
              <RefreshCw className="size-3.5" />
            </button>
            <div className="flex shrink-0 items-center rounded border border-line bg-void p-0.5">
              <button
                type="button"
                aria-label="Desktop viewport"
                onClick={() => setPreviewDevice("desktop")}
                className={cn("grid size-6 place-items-center rounded", previewDevice === "desktop" ? "bg-raised text-ink" : "text-dim")}
              >
                <Monitor className="size-3.5" />
              </button>
              <button
                type="button"
                aria-label="Tablet viewport"
                onClick={() => setPreviewDevice("tablet")}
                className={cn("grid size-6 place-items-center rounded", previewDevice === "tablet" ? "bg-raised text-ink" : "text-dim")}
              >
                <Tablet className="size-3.5" />
              </button>
              <button
                type="button"
                aria-label="Mobile viewport"
                onClick={() => setPreviewDevice("mobile")}
                className={cn("grid size-6 place-items-center rounded", previewDevice === "mobile" ? "bg-raised text-ink" : "text-dim")}
              >
                <Smartphone className="size-3.5" />
              </button>
            </div>
            {previewUrl ? (
              <a
                href={previewUrl}
                target="_blank"
                rel="noreferrer"
                aria-label="Open preview in external browser"
                className="grid size-7 shrink-0 place-items-center rounded border border-line bg-void text-mist hover:text-ink"
              >
                <ExternalLink className="size-3.5" />
              </a>
            ) : null}
          </div>

          {(() => {
            const { browserQaReport, browserQaError } = useIdeStore.getState();
            if (!browserQaReport && !browserQaError) return null;
            return (
              <div className="shrink-0 space-y-1.5 border-b border-line bg-panel/70 px-2.5 py-2 text-[11px]">
                {browserQaError ? (
                  <div className="rounded border border-danger/40 bg-danger/10 px-2 py-1 text-danger">
                    {browserQaError}
                  </div>
                ) : null}
                {browserQaReport ? (
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span
                        className={cn(
                          "rounded border px-1.5 py-0.5 font-mono text-[10px] font-medium uppercase",
                          browserQaReport.passed
                            ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                            : "border-danger/40 bg-danger/10 text-danger",
                        )}
                      >
                        QA {browserQaReport.passed ? "PASSED" : "ISSUES"} · {browserQaReport.durationMs}ms
                      </span>
                      <span className="font-mono text-[10px] text-mist">
                        Console {browserQaReport.consoleErrors.length} · Errors {browserQaReport.pageErrors.length} · Net{" "}
                        {browserQaReport.failedRequests.length}
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-2 font-mono text-[10px] text-dim">
                      <span>Desktop overflow: {browserQaReport.desktop.hasHorizontalOverflow ? "YES" : "NO"}</span>
                      <span>
                        Mobile overflow:{" "}
                        {browserQaReport.mobile ? (browserQaReport.mobile.hasHorizontalOverflow ? "YES" : "NO") : "N/A"}
                      </span>
                      <span>
                        A11y: {browserQaReport.accessibility.imagesMissingAlt} alt /{" "}
                        {browserQaReport.accessibility.unlabeledControls} unlabeled
                      </span>
                    </div>
                    {browserQaReport.desktop.screenshotDataUrl || browserQaReport.mobile?.screenshotDataUrl ? (
                      <div className="grid grid-cols-2 gap-1.5 pt-0.5">
                        {browserQaReport.desktop.screenshotDataUrl ? (
                          <div className="overflow-hidden rounded border border-line bg-void">
                            <div className="border-b border-line px-1.5 py-0.5 font-mono text-[9px] text-dim">
                              Desktop 1280x800
                            </div>
                            <img
                              src={browserQaReport.desktop.screenshotDataUrl}
                              alt="Desktop Playwright QA capture"
                              className="h-16 w-full object-cover object-top"
                            />
                          </div>
                        ) : null}
                        {browserQaReport.mobile?.screenshotDataUrl ? (
                          <div className="overflow-hidden rounded border border-line bg-void">
                            <div className="border-b border-line px-1.5 py-0.5 font-mono text-[9px] text-dim">
                              Mobile 390x844
                            </div>
                            <img
                              src={browserQaReport.mobile.screenshotDataUrl}
                              alt="Mobile Playwright QA capture"
                              className="h-16 w-full object-cover object-top"
                            />
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            );
          })()}

          <div className="flex min-h-0 flex-1 items-stretch justify-center overflow-auto bg-void p-2.5">
            {previewUrl ? (
              <div
                className={cn(
                  "h-full overflow-hidden rounded-lg border border-line bg-white transition-all",
                  previewDevice === "mobile"
                    ? "w-[390px] max-w-full"
                    : previewDevice === "tablet"
                      ? "w-[768px] max-w-full"
                      : "w-full",
                )}
              >
                <iframe
                  key={`url-${frameKey}-${previewUrl}`}
                  title="Workspace Browser Preview"
                  src={previewUrl}
                  sandbox="allow-scripts allow-forms allow-same-origin"
                  className="h-full w-full border-0 bg-white"
                />
              </div>
            ) : previewHtml ? (
              <div
                className={cn(
                  "h-full overflow-hidden rounded-lg border border-line bg-white transition-all",
                  previewDevice === "mobile"
                    ? "w-[390px] max-w-full"
                    : previewDevice === "tablet"
                      ? "w-[768px] max-w-full"
                      : "w-full",
                )}
              >
                <iframe
                  key={`doc-${frameKey}-${previewHtml.length}`}
                  title={previewTitle}
                  srcDoc={previewHtml}
                  sandbox="allow-scripts allow-forms allow-modals allow-popups"
                  className="h-full w-full border-0 bg-white"
                />
              </div>
            ) : (
              <div className="grid h-full w-full place-items-center rounded-lg border border-dashed border-line p-6 text-center">
                <div className="max-w-xs space-y-2">
                  <CheckCircle2 className="mx-auto size-6 text-dim" />
                  <div className="text-xs font-medium text-ink">No preview target loaded</div>
                  <p className="text-[11px] leading-relaxed text-mist">
                    Generate a site via Forge/Group, click Preview HTML on an open `.html` tab, enter a local app URL above, or click Run QA to audit the active workspace with headless Playwright.
                  </p>
                </div>
              </div>
            )}
          </div>

          <div className="shrink-0 border-t border-line bg-panel px-3 py-1.5 font-mono text-[10px] text-dim">
            Console events tracked: {logs.filter((l) => l.channel === "network" && l.level === "error").length} network errors
          </div>
        </div>
      )}
    </div>
  );
}
