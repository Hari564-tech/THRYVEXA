import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import {
  AlertCircle,
  Check,
  Eye,
  FilePlus2,
  KeyRound,
  Play,
  RotateCcw,
  Server,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Square,
  Workflow,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { useIdeStore, type IntelligenceSubTab } from "@/lib/ide-store";
import { regenerateLast, sendPrompt, stopGeneration } from "@/lib/send-prompt";
import { useTYC } from "@/lib/store";
import { cn } from "@/lib/utils";
import { findSpecializedAgent, SPECIALIZED_AGENTS } from "@/modules/agents/catalog";
import { Markdown } from "../markdown";
import { ThinkingTrace } from "../ThinkingTrace";
import { NexusChatComposer } from "./NexusChatComposer";
import { PreviewBrowserPanel } from "./PreviewBrowserPanel";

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

  const conversations = useTYC((s) => s.conversations);
  const activeId = useTYC((s) => s.activeId);
  const selectConversation = useTYC((s) => s.selectConversation);
  const isThinking = useTYC((s) => s.isThinking);
  const thinkingPhase = useTYC((s) => s.thinkingPhase);
  const activeAgentId = useTYC((s) => s.activeAgentId);
  const activeConvo = conversations.find((c) => c.id === activeId) ?? conversations[0];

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
          {isThinking ? thinkingPhase : orchestrating ? "Orchestrating" : "Supervisor ready"}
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
                      <span>{findSpecializedAgent(activeAgentId).name} · Workspace Agent</span>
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
                            {m.role === "user"
                              ? "You"
                              : findSpecializedAgent(
                                  (activeConvo.agentId ?? activeAgentId) as Parameters<typeof findSpecializedAgent>[0],
                                ).name}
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
              ) : (
                <p className="text-mist">No orchestration execution events recorded yet.</p>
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
        /* Live Embedded Browser Preview & Console/Network Inspector */
        <PreviewBrowserPanel active={rightTab === "preview"} />
      )}
    </div>
  );
}
