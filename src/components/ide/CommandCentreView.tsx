import { useCallback, useEffect, useState } from "react";
import {
  Activity,
  AlertCircle,
  ArrowRight,
  Check,
  CheckCircle2,
  Code2,
  Cpu,
  FileCode2,
  FolderGit2,
  KeyRound,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Server,
  ShieldAlert,
  ShieldCheck,
  Square,
  Terminal,
  Wrench,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { useIdeStore } from "@/lib/ide-store";
import { useTYC } from "@/lib/store";
import { cn } from "@/lib/utils";
import type {
  LoopRunDetail,
  LoopRunExtended,
  LoopStreamEvent,
} from "@/modules/loop-engine/controller.server";
import type { AuthorityLevel, LoopPhase, LoopQualityMetrics, LoopType } from "@/modules/loop-engine/types";

const CORE_PIPELINE: Array<{ id: LoopPhase; label: string }> = [
  { id: "CREATED", label: "Trigger" },
  { id: "CONTEXT_BUILDING", label: "Context" },
  { id: "PLANNING", label: "Plan" },
  { id: "SCHEDULING", label: "Schedule" },
  { id: "EXECUTING", label: "Execute" },
  { id: "OBSERVING", label: "Observe" },
  { id: "VERIFYING", label: "Verify" },
  { id: "DIAGNOSING", label: "Diagnose" },
  { id: "REPAIRING", label: "Repair" },
  { id: "REVIEWING", label: "Review" },
  { id: "COMPLETED", label: "Deliver" },
];

const LOOP_TYPE_OPTIONS: Array<{ value: "auto" | LoopType; label: string }> = [
  { value: "auto", label: "Auto-Select Loop Contract" },
  { value: "feature_development", label: "Feature Development Loop" },
  { value: "bug_fix", label: "Bug Fix Loop" },
  { value: "test_repair", label: "Test Repair Loop" },
  { value: "build_repair", label: "Build Repair Loop" },
  { value: "ui_engineering", label: "UI Engineering Loop" },
  { value: "project_understanding", label: "Project Understanding Loop" },
  { value: "code_review", label: "Code Review Loop" },
  { value: "security_remediation", label: "Security Remediation Loop" },
  { value: "dependency_migration", label: "Dependency Migration Loop" },
  { value: "release_engineering", label: "Release Engineering Loop" },
];

type InspectTab = "tasks" | "observations" | "verification" | "approvals" | "delivery";

function phaseBadgeClass(phase: LoopPhase): string {
  if (phase === "COMPLETED") return "border-ok/40 bg-ok/15 text-ok";
  if (phase === "COMPLETED_WITH_WARNINGS") return "border-amber/40 bg-amber/15 text-amber";
  if (phase === "BLOCKED" || phase === "FAILED") return "border-danger/40 bg-danger/15 text-danger";
  if (phase === "WAITING_FOR_APPROVAL" || phase === "PAUSED") return "border-amber/40 bg-amber/10 text-amber";
  if (phase === "CANCELLED") return "border-line bg-raised text-mist";
  return "border-accent/40 bg-accent/15 text-accent";
}

export function CommandCentreView() {
  const setView = useTYC((s) => s.setView);
  const openSettingsSection = useTYC((s) => s.openSettingsSection);
  const model = useTYC((s) => s.model);
  const activeWorkspaceName = useIdeStore((s) => s.activeWorkspaceName);
  const ideStatus = useIdeStore((s) => s.ideStatus);
  const routingMode = useIdeStore((s) => s.routingMode);
  const activeTabPath = useIdeStore((s) => s.activeTabPath);

  const [objective, setObjective] = useState("");
  const [loopType, setLoopType] = useState<"auto" | LoopType>("auto");
  const [authorityLevel, setAuthorityLevel] = useState<AuthorityLevel>(3);
  const [runs, setRuns] = useState<LoopRunExtended[]>([]);
  const [metrics, setMetrics] = useState<LoopQualityMetrics | null>(null);
  const [recoveredIds, setRecoveredIds] = useState<string[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [detail, setDetail] = useState<LoopRunDetail | null>(null);
  const [inspectTab, setInspectTab] = useState<InspectTab>("tasks");
  const [running, setRunning] = useState(false);
  const [liveEvents, setLiveEvents] = useState<LoopStreamEvent[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadRunDetail = useCallback(async (runId: string) => {
    try {
      const res = await fetch(`/api/loop/runs/${encodeURIComponent(runId)}`);
      const data = (await res.json()) as { ok?: boolean; detail?: LoopRunDetail; error?: string };
      if (res.ok && data.ok && data.detail) {
        setDetail(data.detail);
      }
    } catch {
      /* ignore transient */
    }
  }, []);

  const refreshRuns = useCallback(async () => {
    try {
      const res = await fetch("/api/loop/runs");
      const data = (await res.json()) as {
        ok?: boolean;
        runs?: LoopRunExtended[];
        metrics?: LoopQualityMetrics;
        recoveredRunIds?: string[];
      };
      if (!res.ok || !data.ok) return;
      const list = data.runs ?? [];
      setRuns(list);
      setMetrics(data.metrics ?? null);
      if (data.recoveredRunIds?.length) setRecoveredIds(data.recoveredRunIds);
      if (!selectedRunId && list[0]) {
        setSelectedRunId(list[0].id);
        await loadRunDetail(list[0].id);
      } else if (selectedRunId) {
        await loadRunDetail(selectedRunId);
      }
    } catch {
      /* ignore */
    }
  }, [loadRunDetail, selectedRunId]);

  useEffect(() => {
    void refreshRuns();
  }, [refreshRuns]);

  const startEngineeringLoop = async () => {
    const trimmed = objective.trim();
    if (trimmed.length < 3 || running) return;
    setRunning(true);
    setErrorMsg(null);
    setLiveEvents([]);

    try {
      const res = await fetch("/api/loop/runs", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "text/event-stream" },
        body: JSON.stringify({
          objective: trimmed,
          loopType: loopType === "auto" ? undefined : loopType,
          routingMode,
          preferredModelId: model,
          activeFilePath: activeTabPath ?? undefined,
          maxAuthorityLevel: authorityLevel,
          stream: true,
        }),
      });

      const contentType = res.headers.get("content-type") || "";
      if (!res.ok || !contentType.includes("text/event-stream")) {
        const errJson = (await res.json().catch(() => null)) as { error?: string } | null;
        setErrorMsg(errJson?.error || `Loop Engine returned HTTP ${res.status}`);
        setRunning(false);
        return;
      }

      const reader = res.body?.getReader();
      if (!reader) {
        setRunning(false);
        return;
      }
      const decoder = new TextDecoder();
      let buf = "";
      let finishedDetail: LoopRunDetail | null = null;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.startsWith("data:")) continue;
          const payload = line.slice(5).trim();
          if (!payload) continue;
          try {
            const msg = JSON.parse(payload) as {
              kind?: string;
              event?: LoopStreamEvent;
              detail?: LoopRunDetail;
              error?: string;
            };
            if (msg.kind === "event" && msg.event) {
              setLiveEvents((prev) => [...prev.slice(-40), msg.event!]);
            } else if (msg.kind === "done" && msg.detail) {
              finishedDetail = msg.detail;
            } else if (msg.kind === "error" && msg.error) {
              setErrorMsg(msg.error);
            }
          } catch {
            /* ignore partial line */
          }
        }
      }

      if (finishedDetail) {
        setDetail(finishedDetail);
        setSelectedRunId(finishedDetail.run.id);
        if (finishedDetail.delivery?.changedFiles?.length) {
          await useIdeStore
            .getState()
            .syncWorkspaceAfterAgent(finishedDetail.delivery.changedFiles);
        }
      }
      await refreshRuns();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to launch Loop Engine run.");
    } finally {
      setRunning(false);
    }
  };

  const runControlAction = async (
    action: "pause" | "cancel" | "resume" | "retry_task" | "approve" | "deny",
    extra?: { approvalId?: string; taskId?: string },
  ) => {
    if (!detail || running) return;
    setRunning(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/loop/runs/${encodeURIComponent(detail.run.id)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action, preferredModelId: model, ...extra }),
      });
      const data = (await res.json()) as { ok?: boolean; detail?: LoopRunDetail; error?: string };
      if (!res.ok || !data.ok || !data.detail) {
        setErrorMsg(data.error || "Action failed.");
      } else {
        setDetail(data.detail);
        if (data.detail.delivery?.changedFiles?.length) {
          await useIdeStore.getState().syncWorkspaceAfterAgent(data.detail.delivery.changedFiles);
        }
        await refreshRuns();
        toast.success(`Loop action "${action}" applied.`);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Loop control request failed.");
    } finally {
      setRunning(false);
    }
  };

  const openChangedFileInEditor = async (path: string) => {
    setView("ide");
    await useIdeStore.getState().openFile(path);
  };

  const activePhase = liveEvents.at(-1)?.phase ?? detail?.run.loopPhase ?? "CREATED";
  const currentPipelineIdx = CORE_PIPELINE.findIndex((p) => p.id === activePhase);
  const pendingApprovals = detail?.approvals.filter((a) => a.status === "pending") ?? [];
  const staleVerificationsCount = detail?.verifications.filter((v) => v.stale).length ?? 0;

  return (
    <div className="custom-scroll flex min-h-0 flex-1 flex-col overflow-y-auto bg-void text-ink">
      <div className="mx-auto w-full max-w-7xl space-y-5 p-4 md:p-6">
        {/* Command Centre Top Header */}
        <header className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-line bg-panel p-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded bg-accent px-2 py-0.5 font-mono text-[10px] font-bold tracking-wider text-accent-fg uppercase">
                THRYVEXA LOOP ENGINE
              </span>
              <span className="font-mono text-[11px] text-mist uppercase">
                Engineering Command Centre
              </span>
              {detail ? (
                <span className={cn("rounded-full border px-2 py-0.5 font-mono text-[10px] font-medium", phaseBadgeClass(activePhase))}>
                  {activePhase}
                </span>
              ) : null}
            </div>
            <h1 className="text-lg font-semibold text-ink md:text-xl">
              Plan. Execute. Observe. Verify. Repair. Deliver.
            </h1>
            <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] text-mist">
              <span className="inline-flex items-center gap-1">
                <FolderGit2 className="size-3.5 text-accent" />
                Workspace: <strong className="text-ink">{activeWorkspaceName}</strong>
              </span>
              <span>Branch: {ideStatus?.branch ?? "local"}</span>
              <span>Dirty files: {ideStatus?.dirtyCount ?? 0}</span>
              <span>
                AI:{" "}
                <strong className={ideStatus?.llm?.ai ? "text-ok" : "text-danger"}>
                  {ideStatus?.llm?.ai ? `${ideStatus.llm.provider} (${ideStatus.llm.model ?? model})` : "Offline (configure key)"}
                </strong>
              </span>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void refreshRuns()}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-void px-3 text-xs text-mist hover:bg-raised hover:text-ink"
            >
              <RefreshCw className={cn("size-3.5", running && "animate-spin")} />
              Refresh
            </button>
            <button
              type="button"
              onClick={() => setView("ide")}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-raised px-3 text-xs font-medium text-ink hover:border-accent/50"
            >
              <Code2 className="size-3.5 text-accent" />
              Open Code Editor
            </button>
          </div>
        </header>

        {/* Recovery Notice */}
        {recoveredIds.length > 0 ? (
          <div className="flex items-center justify-between gap-3 rounded-xl border border-amber/40 bg-amber/10 px-4 py-2.5 text-xs text-ink">
            <div className="flex items-center gap-2">
              <AlertCircle className="size-4 shrink-0 text-amber" />
              <span>
                Recovered {recoveredIds.length} interrupted run(s) cleanly after restart without duplicating finished tasks.
              </span>
            </div>
            <button
              type="button"
              onClick={() => void loadRunDetail(recoveredIds[0])}
              className="rounded border border-amber/40 bg-void px-2.5 py-1 text-[11px] font-medium text-ink hover:bg-raised"
            >
              Inspect Recovered Run
            </button>
          </div>
        ) : null}

        {/* Engineering Objective Input Box */}
        <section className="space-y-3 rounded-2xl border border-line bg-panel p-4">
          <label htmlFor="tvx-loop-objective" className="block text-xs font-medium text-ink">
            What should THRYVEXA engineer?
          </label>
          <textarea
            id="tvx-loop-objective"
            rows={3}
            value={objective}
            onChange={(e) => setObjective(e.target.value)}
            placeholder="Describe what you want to build, fix, verify, or review across your active repository..."
            className="w-full rounded-xl border border-line bg-void px-3.5 py-2.5 text-sm text-ink placeholder:text-dim outline-none focus:border-accent"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Loop type"
                value={loopType}
                onChange={(e) => setLoopType(e.target.value as "auto" | LoopType)}
                className="h-8 rounded-lg border border-line bg-void px-2.5 text-xs text-ink outline-none focus:border-accent"
              >
                {LOOP_TYPE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <select
                aria-label="Authority boundary"
                value={authorityLevel}
                onChange={(e) => setAuthorityLevel(Number(e.target.value) as AuthorityLevel)}
                className="h-8 rounded-lg border border-line bg-void px-2.5 text-xs text-ink outline-none focus:border-accent"
              >
                <option value={1}>Level 1 · Read-Only</option>
                <option value={2}>Level 2 · Workspace Writes</option>
                <option value={3}>Level 3 · Writes + Tests/Build</option>
                <option value={4}>Level 4 · External Actions</option>
                <option value={5}>Level 5 · Full Authority (Gate High-Impact)</option>
              </select>
            </div>
            <div className="flex items-center gap-2">
              {detail && running ? (
                <button
                  type="button"
                  onClick={() => void runControlAction("cancel")}
                  className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-danger/40 bg-danger/10 px-3 text-xs font-medium text-danger"
                >
                  <Square className="size-3.5" />
                  Cancel Run
                </button>
              ) : null}
              <button
                type="button"
                disabled={running || objective.trim().length < 3}
                onClick={() => void startEngineeringLoop()}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-accent px-4 text-xs font-semibold text-accent-fg disabled:opacity-50"
              >
                <Play className="size-3.5" />
                {running ? "Loop Executing..." : "Start Engineering Loop"}
              </button>
            </div>
          </div>

          {errorMsg ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-danger/40 bg-danger/10 p-3 text-xs text-ink">
              <span>{errorMsg}</span>
              <div className="flex gap-1.5">
                <button
                  type="button"
                  onClick={() => openSettingsSection("api-keys")}
                  className="inline-flex h-7 items-center gap-1 rounded bg-accent px-2.5 text-[11px] font-medium text-accent-fg"
                >
                  <KeyRound className="size-3" />
                  Connect Provider
                </button>
                <button
                  type="button"
                  onClick={() => openSettingsSection("ollama")}
                  className="inline-flex h-7 items-center gap-1 rounded border border-line bg-void px-2.5 text-[11px] text-ink"
                >
                  <Server className="size-3 text-accent" />
                  Ollama
                </button>
              </div>
            </div>
          ) : null}
        </section>

        {/* Live Quality Telemetry Strip */}
        {metrics ? (
          <section className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
            {[
              { label: "Total Runs", value: String(metrics.totalRuns) },
              { label: "Verified Runs", value: String(metrics.completedVerifiedRuns) },
              { label: "Blocked Runs", value: String(metrics.blockedRuns) },
              { label: "First-Pass Rate", value: `${Math.round(metrics.firstPassVerificationRate * 100)}%` },
              { label: "Observations", value: String(metrics.totalObservations) },
              { label: "Tokens Consumed", value: metrics.totalTokensUsed.toLocaleString() },
            ].map((card) => (
              <div key={card.label} className="rounded-xl border border-line bg-panel px-3 py-2.5">
                <div className="font-mono text-[10px] text-dim uppercase">{card.label}</div>
                <div className="mt-1 font-mono text-base font-semibold text-ink">{card.value}</div>
              </div>
            ))}
          </section>
        ) : null}

        {/* 11-Stage Loop Pipeline Bar */}
        <section className="rounded-2xl border border-line bg-panel p-3.5">
          <div className="mb-2 flex items-center justify-between text-[11px] text-mist">
            <span className="font-mono uppercase">
              Loop State Machine {detail ? `· ${detail.contract.title}` : ""}
            </span>
            {detail?.run.stopReason ? (
              <span className="font-mono text-amber">Stop Reason: {detail.run.stopReason}</span>
            ) : null}
          </div>
          <div className="flex items-center gap-1 overflow-x-auto pb-1">
            {CORE_PIPELINE.map((stage, idx) => {
              const isActive = stage.id === activePhase;
              const isPast =
                activePhase === "COMPLETED" ||
                (currentPipelineIdx !== -1 && idx < currentPipelineIdx);
              return (
                <div key={stage.id} className="flex shrink-0 items-center gap-1">
                  <div
                    className={cn(
                      "rounded-lg border px-2.5 py-1 font-mono text-[10px] font-medium",
                      isActive
                        ? "border-accent bg-accent/15 text-accent"
                        : isPast
                          ? "border-ok/40 bg-ok/10 text-ok"
                          : "border-line bg-void text-dim",
                    )}
                  >
                    {idx + 1}. {stage.label}
                  </div>
                  {idx < CORE_PIPELINE.length - 1 ? <ArrowRight className="size-3 text-dim" /> : null}
                </div>
              );
            })}
          </div>
        </section>

        {/* Main Split: Run History Sidebar + Active Run Inspector */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <aside className="space-y-2 rounded-2xl border border-line bg-panel p-3 lg:col-span-4">
            <div className="flex items-center justify-between px-1">
              <h2 className="font-mono text-[11px] font-semibold tracking-wider text-mist uppercase">
                Persisted Runs ({runs.length})
              </h2>
            </div>
            <div className="custom-scroll max-h-[520px] space-y-1.5 overflow-y-auto pr-1">
              {runs.length === 0 ? (
                <p className="rounded-xl border border-line bg-void p-3 text-xs text-mist">
                  No engineering runs yet. Submit an objective above to execute the Loop Engine.
                </p>
              ) : (
                runs.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => {
                      setSelectedRunId(r.id);
                      void loadRunDetail(r.id);
                    }}
                    className={cn(
                      "w-full rounded-xl border p-2.5 text-left transition-colors",
                      selectedRunId === r.id
                        ? "border-accent/60 bg-raised"
                        : "border-line bg-void hover:bg-raised/60",
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className={cn("rounded border px-1.5 py-0.5 font-mono text-[9px] uppercase", phaseBadgeClass(r.loopPhase))}>
                        {r.loopPhase}
                      </span>
                      <span className="font-mono text-[10px] text-dim">
                        {new Date(r.startedAt).toLocaleTimeString()}
                      </span>
                    </div>
                    <p className="mt-1.5 line-clamp-2 text-xs font-medium text-ink">{r.userInstruction}</p>
                    <div className="mt-1.5 flex items-center justify-between font-mono text-[10px] text-mist">
                      <span>{r.loopType.replace(/_/g, " ")}</span>
                      <span>{r.usedTokens} tok</span>
                    </div>
                  </button>
                ))
              )}
            </div>
          </aside>

          <section className="space-y-3 rounded-2xl border border-line bg-panel p-4 lg:col-span-8">
            {!detail ? (
              <div className="grid min-h-64 place-items-center text-center text-xs text-mist">
                Select or start an engineering run to inspect its task DAG, observations, independent verifications, and delivery report.
              </div>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-semibold text-ink">{detail.run.id}</span>
                      <span className={cn("rounded border px-1.5 py-0.5 font-mono text-[10px]", phaseBadgeClass(detail.run.loopPhase))}>
                        {detail.run.loopPhase}
                      </span>
                      {detail.context ? (
                        <span className="rounded border border-line bg-void px-1.5 py-0.5 font-mono text-[10px] text-mist">
                          {detail.context.framework} · {detail.context.workspaceRootHash.slice(0, 8)}
                        </span>
                      ) : null}
                    </div>
                    <p className="mt-1 text-xs text-mist">{detail.run.userInstruction}</p>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {detail.run.loopPhase === "PAUSED" ? (
                      <button
                        type="button"
                        disabled={running}
                        onClick={() => void runControlAction("resume")}
                        className="inline-flex h-7 items-center gap-1 rounded bg-accent px-2.5 text-[11px] font-medium text-accent-fg"
                      >
                        <Play className="size-3" />
                        Resume
                      </button>
                    ) : null}
                    {!["COMPLETED", "COMPLETED_WITH_WARNINGS", "BLOCKED", "FAILED", "CANCELLED"].includes(detail.run.loopPhase) ? (
                      <button
                        type="button"
                        disabled={running}
                        onClick={() => void runControlAction("pause")}
                        className="inline-flex h-7 items-center gap-1 rounded border border-line bg-void px-2.5 text-[11px] text-ink"
                      >
                        <Pause className="size-3" />
                        Pause
                      </button>
                    ) : null}
                  </div>
                </div>

                {/* Offline / Blocked Guidance */}
                {detail.run.loopPhase === "BLOCKED" && detail.run.stopReason === "AI_NOT_CONFIGURED" ? (
                  <div className="rounded-xl border border-danger/40 bg-danger/10 p-3 text-xs">
                    <div className="font-medium text-ink">AI Provider Required — Zero Fake Output</div>
                    <p className="mt-1 text-mist">{detail.delivery?.summary}</p>
                    <div className="mt-2.5 flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => openSettingsSection("api-keys")}
                        className="inline-flex h-7 items-center gap-1 rounded bg-accent px-2.5 text-[11px] font-medium text-accent-fg"
                      >
                        <KeyRound className="size-3" />
                        Connect OpenRouter / Provider
                      </button>
                      <button
                        type="button"
                        onClick={() => openSettingsSection("ollama")}
                        className="inline-flex h-7 items-center gap-1 rounded border border-line bg-void px-2.5 text-[11px] text-ink"
                      >
                        <Server className="size-3 text-accent" />
                        Connect Local Ollama
                      </button>
                    </div>
                  </div>
                ) : null}

                {/* Sub-tabs */}
                <div className="flex flex-wrap gap-1 border-b border-line pb-2">
                  {(
                    [
                      { id: "tasks", label: `Task Graph (${detail.tasks.length})`, icon: Cpu },
                      { id: "observations", label: `Observations (${detail.observations.length})`, icon: Terminal },
                      {
                        id: "verification",
                        label: `Verification (${detail.verifications.filter((v) => !v.stale && v.passed).length}/${detail.verifications.filter((v) => !v.stale).length})`,
                        icon: ShieldCheck,
                      },
                      { id: "approvals", label: `Approvals (${pendingApprovals.length})`, icon: ShieldAlert },
                      { id: "delivery", label: "Review & Delivery", icon: CheckCircle2 },
                    ] as const
                  ).map((t) => {
                    const Icon = t.icon;
                    return (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => setInspectTab(t.id)}
                        className={cn(
                          "inline-flex h-7 items-center gap-1.5 rounded-lg px-2.5 text-[11px] font-medium",
                          inspectTab === t.id ? "bg-raised text-ink" : "text-mist hover:text-ink",
                        )}
                      >
                        <Icon className="size-3.5 text-accent" />
                        {t.label}
                      </button>
                    );
                  })}
                </div>

                {/* Tab Body */}
                <div className="custom-scroll max-h-[420px] space-y-2 overflow-y-auto pr-1 text-xs">
                  {inspectTab === "tasks" ? (
                    detail.tasks.length === 0 ? (
                      <p className="text-mist">No decomposed tasks persisted for this run.</p>
                    ) : (
                      detail.tasks.map((t) => (
                        <div key={t.id} className="rounded-xl border border-line bg-void p-3">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-medium text-ink">{t.title}</span>
                            <div className="flex items-center gap-1.5">
                              {t.status === "failed" ? (
                                <button
                                  type="button"
                                  disabled={running}
                                  onClick={() => void runControlAction("retry_task", { taskId: t.id })}
                                  className="inline-flex h-6 items-center gap-1 rounded border border-line bg-panel px-2 text-[10px] text-ink hover:border-accent"
                                >
                                  <RotateCcw className="size-2.5" />
                                  Retry
                                </button>
                              ) : null}
                              <span className="rounded bg-raised px-2 py-0.5 font-mono text-[10px] uppercase text-mist">
                                {t.status} · {t.verificationStage}
                              </span>
                            </div>
                          </div>
                          <div className="mt-1 flex flex-wrap gap-3 font-mono text-[10px] text-dim">
                            <span className="text-accent">@{t.assignedAgent}</span>
                            <span>deps: {t.dependsOn.length}</span>
                            {t.writePaths.length > 0 ? <span>writes: {t.writePaths.join(", ")}</span> : null}
                          </div>
                          {t.resultSummary ? (
                            <p className="mt-1.5 whitespace-pre-wrap text-[11px] text-mist">{t.resultSummary}</p>
                          ) : null}
                          {t.error ? <p className="mt-1 text-[11px] text-danger">{t.error}</p> : null}
                        </div>
                      ))
                    )
                  ) : inspectTab === "observations" ? (
                    detail.observations.length === 0 ? (
                      <p className="text-mist">No ACI tool observations recorded yet.</p>
                    ) : (
                      detail.observations.map((obs) => (
                        <div key={obs.id} className="rounded-xl border border-line bg-void p-2.5">
                          <div className="flex items-center justify-between font-mono text-[10px]">
                            <span className={obs.ok ? "text-ok" : "text-danger"}>
                              {obs.toolName} · L{obs.authorityLevel} · @{obs.agentId}
                            </span>
                            <span className="text-dim">
                              {obs.ok ? "OK" : `EXIT ${obs.exitCode ?? "?"}`} · {obs.durationMs}ms
                            </span>
                          </div>
                          <p className="mt-1 text-[11px] text-mist">{obs.outputSummary}</p>
                        </div>
                      ))
                    )
                  ) : inspectTab === "verification" ? (
                    <div className="space-y-2">
                      {staleVerificationsCount > 0 ? (
                        <div className="rounded-lg border border-amber/40 bg-amber/10 px-3 py-1.5 text-[11px] text-amber">
                          {staleVerificationsCount} older check(s) marked STALE because workspace files changed afterwards.
                        </div>
                      ) : null}
                      {detail.verifications.length === 0 ? (
                        <p className="text-mist">No independent verification checks executed yet.</p>
                      ) : (
                        detail.verifications.map((v) => (
                          <div key={v.id} className="rounded-xl border border-line bg-void p-2.5">
                            <div className="flex items-center justify-between gap-2 font-mono text-[10px]">
                              <span className="text-ink">
                                {v.verifierTool} · <code>{v.commandOrCheck}</code>
                              </span>
                              <div className="flex gap-1.5">
                                {v.stale ? (
                                  <span className="rounded bg-amber/20 px-1.5 py-0.5 text-amber">STALE</span>
                                ) : null}
                                <span
                                  className={cn(
                                    "rounded px-1.5 py-0.5",
                                    v.passed ? "bg-ok/20 text-ok" : "bg-danger/20 text-danger",
                                  )}
                                >
                                  {v.passed ? "PASS" : "FAIL"}
                                </span>
                              </div>
                            </div>
                            <p className="mt-1 whitespace-pre-wrap text-[11px] text-mist">{v.evidenceSummary}</p>
                          </div>
                        ))
                      )}
                    </div>
                  ) : inspectTab === "approvals" ? (
                    detail.approvals.length === 0 ? (
                      <p className="text-mist">No gated Authority Level 4/5 approvals triggered in this run.</p>
                    ) : (
                      detail.approvals.map((app) => (
                        <div key={app.id} className="space-y-2 rounded-xl border border-amber/40 bg-void p-3">
                          <div className="flex items-center justify-between font-mono text-[10px]">
                            <span className="text-amber">
                              Authority L{app.authorityLevel} · {app.actionType}
                            </span>
                            <span className="uppercase text-mist">{app.status}</span>
                          </div>
                          <div className="font-medium text-ink">Target: {app.target}</div>
                          <div className="font-mono text-[10px] text-dim">
                            Bound SHA-256: {app.artifactHash.slice(0, 16)}
                          </div>
                          <p className="text-[11px] text-mist">{app.reason}</p>
                          {app.status === "pending" ? (
                            <div className="flex gap-2">
                              <button
                                type="button"
                                disabled={running}
                                onClick={() => void runControlAction("approve", { approvalId: app.id })}
                                className="inline-flex h-7 items-center gap-1 rounded bg-ok px-2.5 text-[11px] font-medium text-black"
                              >
                                <Check className="size-3" />
                                Approve & Continue
                              </button>
                              <button
                                type="button"
                                disabled={running}
                                onClick={() => void runControlAction("deny", { approvalId: app.id })}
                                className="inline-flex h-7 items-center gap-1 rounded border border-danger/40 px-2.5 text-[11px] text-danger"
                              >
                                <XCircle className="size-3" />
                                Deny
                              </button>
                            </div>
                          ) : null}
                        </div>
                      ))
                    )
                  ) : (
                    <div className="space-y-3">
                      {detail.review ? (
                        <div className="rounded-xl border border-line bg-void p-3">
                          <div className="flex items-center justify-between font-mono text-[10px]">
                            <span className="text-accent">Independent Review (@{detail.review.reviewerAgent})</span>
                            <span className="uppercase text-ink">{detail.review.verdict}</span>
                          </div>
                          <p className="mt-1 text-[11px] text-mist">{detail.review.summary}</p>
                          {detail.review.findings.length > 0 ? (
                            <ul className="mt-2 list-disc space-y-0.5 pl-4 text-[11px] text-amber">
                              {detail.review.findings.map((f, i) => (
                                <li key={i}>{f}</li>
                              ))}
                            </ul>
                          ) : null}
                        </div>
                      ) : null}

                      {detail.delivery ? (
                        <div className="rounded-xl border border-line bg-void p-3 space-y-2">
                          <div className="flex items-center justify-between font-mono text-[10px]">
                            <span className="uppercase text-ink">Delivery State: {detail.delivery.deliveryState}</span>
                            <span className="text-mist">
                              Checks {detail.delivery.verificationSummary.passed}/{detail.delivery.verificationSummary.total}
                            </span>
                          </div>
                          <p className="text-[11px] text-mist">{detail.delivery.summary}</p>
                          {detail.delivery.changedFiles.length > 0 ? (
                            <div className="space-y-1 pt-1">
                              <div className="font-mono text-[10px] text-dim uppercase">Changed Files on Disk</div>
                              {detail.delivery.changedFiles.map((cf) => (
                                <div key={cf.path} className="flex items-center justify-between rounded-lg border border-line bg-panel px-2.5 py-1.5">
                                  <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-ink">
                                    <FileCode2 className="size-3.5 text-accent" />
                                    <span className="uppercase text-mist">{cf.op}</span>
                                    <span>{cf.path}</span>
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => void openChangedFileInEditor(cf.path)}
                                    className="rounded border border-line bg-void px-2 py-0.5 text-[10px] text-ink hover:border-accent"
                                  >
                                    Open in Editor
                                  </button>
                                </div>
                              ))}
                            </div>
                          ) : null}
                        </div>
                      ) : (
                        <p className="text-mist">Delivery report will appear once verification & review complete.</p>
                      )}
                    </div>
                  )}
                </div>
              </>
            )}
          </section>
        </div>

        {/* Live Stream Ticker during Active Execution */}
        {liveEvents.length > 0 ? (
          <section className="rounded-2xl border border-line bg-panel p-3">
            <div className="mb-1.5 flex items-center gap-1.5 font-mono text-[10px] text-accent uppercase">
              <Activity className="size-3" />
              Live Loop Engine Stream
            </div>
            <div className="custom-scroll max-h-36 space-y-1 overflow-y-auto font-mono text-[11px] text-mist">
              {liveEvents.map((ev, i) => (
                <div key={i}>
                  <span className="text-accent">[{ev.phase}]</span> {ev.detail || ev.type}
                </div>
              ))}
            </div>
          </section>
        ) : null}
      </div>
    </div>
  );
}

void Wrench;
