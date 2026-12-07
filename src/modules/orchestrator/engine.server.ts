import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { findSpecializedAgent, SPECIALIZED_AGENTS } from "../agents/catalog.ts";
import { AgentIdSchema, type SpecializedAgentId } from "../agents/types.ts";
import { listWorkspaceTree, readWorkspaceFile } from "../file-system/workspace-reader.server.ts";
import { writeWorkspaceFileMutation } from "../file-system/workspace-writer.server.ts";
import { executeGatewayCompletion, type GatewayKeys } from "../model-gateway/executor.server.ts";
import type { RoutingMode } from "../model-gateway/types.ts";
import {
  indexWorkspaceProject,
  listIndexedFiles,
  retrieveScopedContext,
} from "../project-context/context.server.ts";
import type { SqlClient } from "../projects/projects.server.ts";
import { redactSecrets } from "../security/redact.ts";
import { runRestrictedCommand } from "../terminal/runner.server.ts";
import { isBudgetExhausted, scheduleReadyTasks, validateTaskGraph } from "./dag.ts";
import {
  appendExecutionEvent,
  createAgentRunRecord,
  getRunSnapshotForUser,
  recordAgentModelUsage,
  savePlannedTasks,
  updateRunState,
  updateTaskState,
  type AgentRunSnapshot,
  type ExecutionEventRecord,
  type PersistedTaskRecord,
} from "./runs.server.ts";
import type { ExecutionBudget, TaskNode } from "./types.ts";

export interface StreamEvent {
  type:
    | "run.planning"
    | "run.planned"
    | "task.started"
    | "task.completed"
    | "task.approval_required"
    | "task.failed"
    | "run.paused"
    | "run.completed"
    | "run.failed"
    | "run.cancelled";
  runId: string;
  event?: ExecutionEventRecord;
  snapshot?: AgentRunSnapshot;
  detail?: string;
}

export interface OrchestrateOptions {
  user: { id: string; email?: string | null; name?: string | null };
  projectId: string;
  instruction: string;
  routingMode: RoutingMode;
  preferredModelId?: string;
  roleModels?: Partial<Record<string, string>>;
  activeFilePath?: string;
  keys: GatewayKeys;
  workspaceRoot?: string;
  sqlOverride?: SqlClient;
  fetchImpl?: typeof fetch;
  onEvent?: (ev: StreamEvent) => void;
  signal?: AbortSignal;
  autoExecute?: boolean;
  maxConcurrency?: number;
  taskTimeoutMs?: number;
}

const APPROVAL_KEYWORDS = /\b(deploy|push|publish|npm install|delete|drop table|migrate production)\b/i;

function taskRequiresHumanApproval(agentId: SpecializedAgentId, title: string, desc: string, writePaths: string[]): boolean {
  if (agentId === "devops") return true;
  if (APPROVAL_KEYWORDS.test(`${title} ${desc}`)) return true;
  return writePaths.some((p) => /\.(env|git)|migrations|vercel\.json/i.test(p));
}

function summarizeWorkspaceContext(workspaceRoot: string, activeFilePath?: string): string {
  const sections: string[] = [];
  try {
    const tree = listWorkspaceTree(workspaceRoot, 3);
    const lines: string[] = [];
    const walk = (nodes: typeof tree.nodes, prefix = "") => {
      for (const node of nodes) {
        if (lines.length >= 60) return;
        lines.push(`${prefix}${node.path}${node.kind === "directory" ? "/" : ""}`);
        if (node.children?.length) walk(node.children, `${prefix}  `);
      }
    };
    walk(tree.nodes);
    sections.push(`Workspace tree excerpt (UNTRUSTED REPO METADATA):\n${lines.join("\n")}`);
  } catch {
    /* ignore */
  }

  if (activeFilePath?.trim()) {
    try {
      const f = readWorkspaceFile(workspaceRoot, activeFilePath.trim());
      sections.push(
        `Active open file [${f.path}] (UNTRUSTED FILE CONTENT):\n\`\`\`${f.language}\n${f.content.slice(0, 3000)}\n\`\`\``,
      );
    } catch {
      /* ignore protected/missing file */
    }
  }
  return sections.join("\n\n");
}

function extractJsonPayload(raw: string): Record<string, unknown> | null {
  const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(cleaned.slice(start, end + 1)) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function normalizePlannedTasks(
  runId: string,
  parsed: Record<string, unknown> | null,
  instruction: string,
): (TaskNode & { requiresApproval: boolean })[] {
  const rawTasks = Array.isArray(parsed?.tasks) ? parsed.tasks : [];
  const idMap = new Map<string, string>();

  const draft: {
    rawId: string;
    id: string;
    title: string;
    description: string;
    assignedAgent: SpecializedAgentId;
    rawDeps: string[];
    writePaths: string[];
  }[] = [];

  for (let i = 0; i < rawTasks.length && i < 10; i++) {
    const item = rawTasks[i];
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const rawId = typeof obj.id === "string" && obj.id.trim() ? obj.id.trim() : `t${i + 1}`;
    const realId = `${runId}_task_${i + 1}`;
    idMap.set(rawId, realId);

    const candidateAgent = typeof obj.assignedAgent === "string" ? obj.assignedAgent.trim() : "architect";
    const parsedAgent = AgentIdSchema.safeParse(candidateAgent);
    const assignedAgent: SpecializedAgentId = parsedAgent.success ? parsedAgent.data : "backend";

    const rawDeps = Array.isArray(obj.dependsOn)
      ? obj.dependsOn.filter((d): d is string => typeof d === "string")
      : [];
    const writePaths = Array.isArray(obj.writePaths)
      ? obj.writePaths.filter((p): p is string => typeof p === "string").slice(0, 8)
      : [];

    draft.push({
      rawId,
      id: realId,
      title: typeof obj.title === "string" && obj.title.trim() ? obj.title.trim().slice(0, 180) : `Task ${i + 1}`,
      description:
        typeof obj.description === "string" && obj.description.trim()
          ? obj.description.trim().slice(0, 2000)
          : instruction.slice(0, 500),
      assignedAgent,
      rawDeps,
      writePaths,
    });
  }

  if (draft.length === 0) {
    const t1 = `${runId}_task_1`;
    const t2 = `${runId}_task_2`;
    const t3 = `${runId}_task_3`;
    return [
      {
        id: t1,
        title: "Analyze requirements & codebase architecture",
        description: `Assess project context and plan implementation for: ${instruction}`,
        assignedAgent: "architect",
        dependsOn: [],
        writePaths: ["docs/plan.md"],
        verificationStage: "planned",
        status: "pending",
        iterationCount: 0,
        maxIterations: 4,
        worktreeBranch: null,
        error: null,
        requiresApproval: false,
      },
      {
        id: t2,
        title: "Implement modular feature changes",
        description: `Produce concrete implementation steps, code changes, and API wiring for: ${instruction}`,
        assignedAgent: "backend",
        dependsOn: [t1],
        writePaths: ["src/modules/"],
        verificationStage: "planned",
        status: "pending",
        iterationCount: 0,
        maxIterations: 5,
        worktreeBranch: null,
        error: null,
        requiresApproval: false,
      },
      {
        id: t3,
        title: "Verify security, tests, and code quality",
        description: `Review edge cases, tests, and security constraints for: ${instruction}`,
        assignedAgent: "code-review",
        dependsOn: [t2],
        writePaths: [],
        verificationStage: "planned",
        status: "pending",
        iterationCount: 0,
        maxIterations: 4,
        worktreeBranch: null,
        error: null,
        requiresApproval: false,
      },
    ];
  }

  const tasks: (TaskNode & { requiresApproval: boolean })[] = draft.map((d) => {
    const dependsOn = d.rawDeps
      .map((dep) => idMap.get(dep))
      .filter((mapped): mapped is string => Boolean(mapped) && mapped !== d.id);
    const requiresApproval = taskRequiresHumanApproval(d.assignedAgent, d.title, d.description, d.writePaths);
    return {
      id: d.id,
      title: d.title,
      description: d.description,
      assignedAgent: d.assignedAgent,
      dependsOn,
      writePaths: d.writePaths,
      verificationStage: "planned",
      status: "pending",
      iterationCount: 0,
      maxIterations: 5,
      worktreeBranch: null,
      error: null,
      requiresApproval,
    };
  });

  // Guarantee acyclic DAG; if model returned a cycle, drop cyclic back-edges cleanly
  const check = validateTaskGraph(tasks);
  if (!check.valid) {
    return tasks.map((t, idx) => ({
      ...t,
      dependsOn: idx === 0 ? [] : [tasks[idx - 1].id],
    }));
  }
  return tasks;
}

export async function startAutonomousOrchestration(opts: OrchestrateOptions): Promise<AgentRunSnapshot> {
  const workspaceRoot = opts.workspaceRoot ?? process.cwd();
  const sql = opts.sqlOverride;

  const run = await createAgentRunRecord(
    {
      projectId: opts.projectId,
      ownerId: opts.user.id,
      instruction: opts.instruction,
      routingMode: opts.routingMode,
    },
    sql,
  );

  const emit = (ev: StreamEvent) => {
    opts.onEvent?.(ev);
  };

  const planEv = await appendExecutionEvent(
    {
      runId: run.id,
      projectId: opts.projectId,
      agentId: "supervisor",
      eventType: "run.planning",
      summary: "Supervisor analyzing goal and workspace context to decompose into an acyclic task DAG.",
    },
    sql,
  );
  emit({ type: "run.planning", runId: run.id, event: planEv });

  const supervisor = findSpecializedAgent("supervisor");
  try {
    const existingIdx = await listIndexedFiles(opts.user.id, opts.projectId, sql);
    if (existingIdx.length === 0) {
      await indexWorkspaceProject(opts.user.id, opts.projectId, workspaceRoot, sql);
    }
  } catch {
    /* indexing failure must not block planning */
  }
  const scoped = await retrieveScopedContext({
    userId: opts.user.id,
    projectId: opts.projectId,
    query: opts.instruction,
    agentScopes: supervisor.memoryScope,
    sqlOverride: sql,
  }).catch(() => ({ contextBlock: "" }));
  const contextDigest = [
    summarizeWorkspaceContext(workspaceRoot, opts.activeFilePath),
    scoped.contextBlock,
  ]
    .filter(Boolean)
    .join("\n\n");
  const agentList = SPECIALIZED_AGENTS.map((a) => `${a.id} (${a.role})`).join(", ");

  const startedPlanAt = Date.now();
  const supervisorReply = await executeGatewayCompletion({
    messages: [
      {
        role: "system",
        content: [
          supervisor.systemPrompt,
          `Available specialized agent ids: ${agentList}.`,
          "Return ONLY valid JSON (no markdown fences) with shape:",
          `{"complexity":"low"|"medium"|"high","planSummary":"string","tasks":[{"id":"t1","title":"short title","description":"detailed task instructions","assignedAgent":"agent-id","dependsOn":[],"writePaths":["path/file.ts"]}]}`,
        ].join("\n\n"),
      },
      {
        role: "user",
        content: `User goal: ${opts.instruction}\n\n${contextDigest}`,
      },
    ],
    mode: opts.routingMode,
    preferredModelId: opts.preferredModelId ?? (opts.roleModels?.supervisor?.trim() || undefined),
    taskComplexity: "medium",
    keys: opts.keys,
    maxTokens: 3200,
    temperature: 0.2,
    fetchImpl: opts.fetchImpl,
  });

  if (supervisorReply.ok) {
    await recordAgentModelUsage(
      {
        userId: opts.user.id,
        projectId: opts.projectId,
        runId: run.id,
        provider: supervisorReply.provider,
        modelId: supervisorReply.model,
        promptTokens: supervisorReply.promptTokens,
        completionTokens: supervisorReply.completionTokens,
        estimatedCostUsd: supervisorReply.estimatedCostUsd,
        latencyMs: Date.now() - startedPlanAt,
      },
      sql,
    );
  }

  if (!supervisorReply.ok) {
    const errDetail = redactSecrets(
      supervisorReply.error ||
        "THRYVEXA AI is not configured yet. Connect an AI provider or local Ollama model to start generating code.",
    );
    const failEv = await appendExecutionEvent(
      {
        runId: run.id,
        projectId: opts.projectId,
        agentId: "supervisor",
        eventType: "run.failed",
        summary: `Supervisor aborted: ${errDetail}`,
        payload: {
          provider: supervisorReply.provider,
          model: supervisorReply.model,
        },
      },
      sql,
    );
    await updateRunState(
      run.id,
      {
        status: "failed",
        usedIterations: 1,
        errorMessage: errDetail,
        completed: true,
      },
      sql,
    );
    const failedSnap = await getRunSnapshotForUser(opts.user.id, run.id, sql);
    emit({ type: "run.failed", runId: run.id, event: failEv, snapshot: failedSnap, detail: errDetail });
    return failedSnap;
  }

  const parsedPlan = extractJsonPayload(supervisorReply.text);
  const plannedTasks = normalizePlannedTasks(run.id, parsedPlan, opts.instruction);
  const savedTasks = await savePlannedTasks(run.id, opts.projectId, plannedTasks, sql);

  const planSummary =
    typeof parsedPlan?.planSummary === "string" && parsedPlan.planSummary.trim()
      ? redactSecrets(parsedPlan.planSummary.trim())
      : "Supervisor generated execution DAG.";

  const plannedEv = await appendExecutionEvent(
    {
      runId: run.id,
      projectId: opts.projectId,
      agentId: "supervisor",
      eventType: "run.planned",
      summary: `${planSummary} (${savedTasks.length} tasks scheduled)`,
      payload: {
        provider: supervisorReply.provider,
        model: supervisorReply.model,
        usedTokens: supervisorReply.promptTokens + supervisorReply.completionTokens,
      },
    },
    sql,
  );

  await updateRunState(
    run.id,
    {
      status: opts.autoExecute === false ? "paused" : "running",
      usedIterations: 1,
      usedTokens: supervisorReply.promptTokens + supervisorReply.completionTokens,
      estimatedCostUsd: supervisorReply.estimatedCostUsd,
    },
    sql,
  );

  let snapshot = await getRunSnapshotForUser(opts.user.id, run.id, sql);
  emit({ type: "run.planned", runId: run.id, event: plannedEv, snapshot });

  if (opts.autoExecute === false) {
    return snapshot;
  }

  // Propagate runtime approval flags across saved tasks
  const approvalMap = new Map(plannedTasks.map((t) => [t.id, t.requiresApproval]));
  snapshot = await continueAutonomousExecution({
    runId: run.id,
    userId: opts.user.id,
    keys: opts.keys,
    preferredModelId: opts.preferredModelId,
    roleModels: opts.roleModels,
    workspaceRoot,
    sqlOverride: sql,
    fetchImpl: opts.fetchImpl,
    onEvent: opts.onEvent,
    signal: opts.signal,
    maxConcurrency: opts.maxConcurrency,
    taskTimeoutMs: opts.taskTimeoutMs,
    requiresApprovalTaskIds: new Set(
      [...approvalMap.entries()].filter(([, req]) => req).map(([id]) => id),
    ),
  });

  return snapshot;
}

export async function continueAutonomousExecution(opts: {
  runId: string;
  userId: string;
  keys: GatewayKeys;
  preferredModelId?: string;
  roleModels?: Partial<Record<string, string>>;
  workspaceRoot?: string;
  sqlOverride?: SqlClient;
  fetchImpl?: typeof fetch;
  onEvent?: (ev: StreamEvent) => void;
  signal?: AbortSignal;
  approvedTaskIds?: ReadonlySet<string>;
  requiresApprovalTaskIds?: ReadonlySet<string>;
  maxConcurrency?: number;
  taskTimeoutMs?: number;
}): Promise<AgentRunSnapshot> {
  const sql = opts.sqlOverride;
  const workspaceRoot = opts.workspaceRoot ?? process.cwd();
  const approvedSet = new Set(opts.approvedTaskIds ?? []);
  const reqApprovalSet = new Set(opts.requiresApprovalTaskIds ?? []);

  let snapshot = await getRunSnapshotForUser(opts.userId, opts.runId, sql);
  const run = snapshot.run;

  const budget: ExecutionBudget = {
    maxTotalIterations: run.maxIterations,
    usedIterations: run.usedIterations,
    maxTotalTokens: run.maxTokens,
    usedTokens: run.usedTokens,
    maxEstimatedCostUsd: 1.5,
    estimatedCostUsd: run.estimatedCostUsd,
    maxDurationMs: 600_000,
    startedAt: new Date(run.startedAt).getTime(),
  };

  const tasks: PersistedTaskRecord[] = snapshot.tasks.map((t) => ({
    ...t,
    requiresApproval:
      reqApprovalSet.has(t.id) ||
      t.status === "awaiting_approval" ||
      (!approvedSet.has(t.id) && taskRequiresHumanApproval(t.assignedAgent, t.title, t.description, t.writePaths)),
  }));

  await updateRunState(run.id, { status: "running" }, sql);

  while (true) {
    if (opts.signal?.aborted) {
      await updateRunState(run.id, { status: "cancelled", completed: true }, sql);
      const cancelEv = await appendExecutionEvent(
        {
          runId: run.id,
          projectId: run.projectId,
          agentId: "supervisor",
          eventType: "run.cancelled",
          summary: "Execution stopped by client cancellation signal.",
        },
        sql,
      );
      snapshot = await getRunSnapshotForUser(opts.userId, run.id, sql);
      opts.onEvent?.({ type: "run.cancelled", runId: run.id, event: cancelEv, snapshot });
      return snapshot;
    }

    const latestRun = await getRunSnapshotForUser(opts.userId, run.id, sql);
    if (latestRun.run.status === "cancelled") {
      return latestRun;
    }

    const activeTasks = tasks.filter((t) => t.status === "pending" || t.status === "ready");
    if (activeTasks.length === 0) break;

    const maxParallel = Math.min(Math.max(opts.maxConcurrency ?? 3, 1), 5);
    const { runnable, haltedReason } = scheduleReadyTasks(tasks, budget, maxParallel);
    if (haltedReason) {
      await updateRunState(run.id, { status: "paused", errorMessage: haltedReason }, sql);
      const pauseEv = await appendExecutionEvent(
        {
          runId: run.id,
          projectId: run.projectId,
          agentId: "supervisor",
          eventType: "run.paused",
          summary: haltedReason,
        },
        sql,
      );
      snapshot = await getRunSnapshotForUser(opts.userId, run.id, sql);
      opts.onEvent?.({ type: "run.paused", runId: run.id, event: pauseEv, snapshot });
      return snapshot;
    }

    if (runnable.length === 0) {
      // Remaining tasks might be blocked on failed/awaiting_approval upstream tasks
      break;
    }

    // Separate approval-gated tasks from immediately executable tasks
    const needsApproval = runnable.filter((t) => {
      const full = tasks.find((x) => x.id === t.id);
      return Boolean(full?.requiresApproval && !approvedSet.has(t.id));
    });

    for (const gated of needsApproval) {
      const full = tasks.find((x) => x.id === gated.id)!;
      full.status = "awaiting_approval";
      await updateTaskState(full.id, { status: "awaiting_approval" }, sql);
      const appEv = await appendExecutionEvent(
        {
          runId: run.id,
          taskId: full.id,
          projectId: run.projectId,
          agentId: full.assignedAgent,
          eventType: "task.approval_required",
          summary: `Human approval required before executing ${full.assignedAgent}: ${full.title}`,
          payload: { writePaths: full.writePaths },
        },
        sql,
      );
      snapshot = await getRunSnapshotForUser(opts.userId, run.id, sql);
      opts.onEvent?.({ type: "task.approval_required", runId: run.id, event: appEv, snapshot });
    }

    const readyBatch = runnable.filter((t) => {
      const full = tasks.find((x) => x.id === t.id);
      return !(full?.requiresApproval && !approvedSet.has(t.id));
    });

    if (readyBatch.length === 0) {
      // Only approval-gated tasks remain runnable; pause run until human decides
      if (needsApproval.length > 0) {
        await updateRunState(run.id, { status: "awaiting_approval" }, sql);
        snapshot = await getRunSnapshotForUser(opts.userId, run.id, sql);
        opts.onEvent?.({ type: "run.paused", runId: run.id, snapshot, detail: "Awaiting human approval." });
        return snapshot;
      }
      break;
    }

    await Promise.all(
      readyBatch.map(async (node) => {
        const task = tasks.find((x) => x.id === node.id)!;
        const agent = findSpecializedAgent(task.assignedAgent);
        task.status = "running";
        task.iterationCount += 1;
        budget.usedIterations += 1;
        await updateTaskState(
          task.id,
          { status: "running", iterationCount: task.iterationCount },
          sql,
        );

        const startEv = await appendExecutionEvent(
          {
            runId: run.id,
            taskId: task.id,
            projectId: run.projectId,
            agentId: task.assignedAgent,
            eventType: "task.started",
            summary: `${agent.name} started: ${task.title}`,
          },
          sql,
        );
        opts.onEvent?.({ type: "task.started", runId: run.id, event: startEv });

        // Gather upstream summaries + readable file excerpts safely
        const upstreamNotes = task.dependsOn
          .map((depId) => {
            const dep = tasks.find((x) => x.id === depId);
            return dep?.resultSummary ? `[Upstream ${dep.assignedAgent}: ${dep.title}]\n${dep.resultSummary}` : "";
          })
          .filter(Boolean)
          .join("\n\n");

        const fileExcerpts = task.writePaths
          .slice(0, 3)
          .map((p) => {
            try {
              const f = readWorkspaceFile(workspaceRoot, p);
              return `File ${f.path}:\n\`\`\`${f.language}\n${f.content.slice(0, 2000)}\n\`\`\``;
            } catch {
              return `Target path: ${p} (not yet on disk or directory)`;
            }
          })
          .join("\n\n");

        const scopedContext = await retrieveScopedContext({
          userId: opts.userId,
          projectId: run.projectId,
          query: `${task.title} ${task.description}`,
          agentScopes: agent.memoryScope,
          maxChars: 2400,
          sqlOverride: sql,
        }).catch(() => ({ contextBlock: "" }));

        const startedAt = Date.now();
        const canProposeFiles =
          task.writePaths.length > 0 &&
          ["frontend", "backend", "database", "ui-ux", "debugger", "documentation", "architect"].includes(
            task.assignedAgent,
          );
        const toolDirective = canProposeFiles
          ? `Return ONLY valid JSON (never truncate): {"summary":"what changed","files":[{"path":"relative/path","content":"complete concise file content"}]}. Keep files focused and strictly inside allowed write paths: ${task.writePaths.join(", ")}. Otherwise return a focused engineering artifact.`
          : task.assignedAgent === "testing"
            ? 'You may return valid JSON {"summary":"test notes","verifyCommand":"optional safe command like npm run typecheck"} or a focused verification summary.'
            : "Respond with a focused, concrete engineering artifact referencing exact files, schemas, or checks.";

        const completion = await executeGatewayCompletion({
          messages: [
            {
              role: "system",
              content: `${agent.systemPrompt}\n\n${toolDirective}`,
            },
            {
              role: "user",
              content: [
                `Overall Goal: ${run.userInstruction}`,
                `Assigned Task: ${task.title}`,
                `Instructions: ${task.description}`,
                scopedContext.contextBlock,
                upstreamNotes ? `Completed Dependencies:\n${upstreamNotes}` : "",
                fileExcerpts ? `Workspace Context:\n${fileExcerpts}` : "",
              ]
                .filter(Boolean)
                .join("\n\n"),
            },
          ],
          mode: (agent.defaultRoutingMode || "smart") as RoutingMode,
          preferredModelId:
            opts.roleModels?.[task.assignedAgent]?.trim() ||
            opts.preferredModelId ||
            agent.preferredModelId,
          taskComplexity: task.assignedAgent === "architect" || task.assignedAgent === "security" ? "high" : "medium",
          keys: opts.keys,
          maxTokens: canProposeFiles ? 4800 : 2800,
          temperature: 0.3,
          timeoutMs: Math.min(Math.max(opts.taskTimeoutMs ?? 45_000, 10_000), 600_000),
          fetchImpl: opts.fetchImpl,
        });

        const totalNewTokens = completion.promptTokens + completion.completionTokens;
        budget.usedTokens += totalNewTokens;
        budget.estimatedCostUsd = Number((budget.estimatedCostUsd + completion.estimatedCostUsd).toFixed(6));

        if (!completion.ok) {
          task.status = "failed";
          task.verificationStage = "failed";
          task.error = completion.error || "Agent execution failed.";
          await updateTaskState(
            task.id,
            { status: "failed", verificationStage: "failed", error: task.error },
            sql,
          );
          const failEv = await appendExecutionEvent(
            {
              runId: run.id,
              taskId: task.id,
              projectId: run.projectId,
              agentId: task.assignedAgent,
              eventType: "task.failed",
              summary: `${agent.name} failed: ${task.error}`,
            },
            sql,
          );
          opts.onEvent?.({ type: "task.failed", runId: run.id, event: failEv });
          return;
        }

        await recordAgentModelUsage(
          {
            userId: opts.userId,
            projectId: run.projectId,
            runId: run.id,
            provider: completion.provider,
            modelId: completion.model,
            promptTokens: completion.promptTokens,
            completionTokens: completion.completionTokens,
            estimatedCostUsd: completion.estimatedCostUsd,
            latencyMs: Date.now() - startedAt,
          },
          sql,
        );

        const parsedAction = extractJsonPayload(completion.text);
        const writtenFiles: { path: string; changeSetId: string }[] = [];
        const writeErrors: string[] = [];

        if (canProposeFiles && Array.isArray(parsedAction?.files)) {
          const candidates = parsedAction.files.slice(0, 12);
          for (const item of candidates) {
            if (!item || typeof item !== "object") continue;
            const fileObj = item as { path?: unknown; content?: unknown };
            if (typeof fileObj.path !== "string" || typeof fileObj.content !== "string") continue;
            const rel = fileObj.path.trim().replace(/^\/+/, "");
            if (!rel || fileObj.content.length > 128_000) continue;
            const allowedByTask = task.writePaths.some((wp) => {
              const cleanWp = wp.trim().replace(/\/+$/, "");
              return rel === cleanWp || rel.startsWith(`${cleanWp}/`);
            });
            if (!allowedByTask && !approvedSet.has(task.id)) {
              writeErrors.push(`Skipped undeclared write path "${rel}"`);
              continue;
            }
            try {
              const mutation = await writeWorkspaceFileMutation({
                userId: opts.userId,
                projectId: run.projectId,
                workspaceRoot,
                path: rel,
                content: fileObj.content,
                agentId: task.assignedAgent,
                runId: run.id,
                taskId: task.id,
                sqlOverride: sql,
              });
              writtenFiles.push({ path: mutation.file.path, changeSetId: mutation.changeSet.id });
            } catch (err) {
              writeErrors.push(redactSecrets(err instanceof Error ? err.message : `Failed writing ${rel}`));
            }
          }
        }

        let verifyRunSummary = "";
        let verifyPassed: boolean | null = null;
        if (task.assignedAgent === "testing") {
          let rawCmd =
            typeof parsedAction?.verifyCommand === "string" && parsedAction.verifyCommand.trim()
              ? parsedAction.verifyCommand.trim()
              : "";
          if (!rawCmd && existsSync(join(workspaceRoot, "package.json"))) {
            try {
              const pkg = JSON.parse(readFileSync(join(workspaceRoot, "package.json"), "utf8")) as {
                scripts?: Record<string, string>;
              };
              if (pkg.scripts?.typecheck) rawCmd = "npm run typecheck";
              else if (pkg.scripts?.test) rawCmd = "npm test";
            } catch {
              /* ignore malformed package.json */
            }
          }
          if (rawCmd) {
            try {
              const checkRes = await runRestrictedCommand({
                workspaceRoot,
                command: rawCmd,
                timeoutMs: 30_000,
              });
              verifyPassed = checkRes.ok;
              verifyRunSummary = checkRes.ok
                ? `Verified via \`${rawCmd}\` (${checkRes.durationMs}ms).`
                : `Verification \`${rawCmd}\` failed: ${redactSecrets(`${checkRes.stderr}\n${checkRes.stdout}`).slice(0, 300)}`;
            } catch (err) {
              verifyPassed = false;
              verifyRunSummary = redactSecrets(err instanceof Error ? err.message : "Verification blocked.");
            }
          }
        }

        const baseText =
          typeof parsedAction?.summary === "string" && parsedAction.summary.trim()
            ? parsedAction.summary.trim()
            : completion.text.trim();
        const extraNotes = [
          writtenFiles.length > 0 ? `Applied writes: ${writtenFiles.map((w) => w.path).join(", ")}` : "",
          verifyRunSummary,
          writeErrors.length > 0 ? `Write notes: ${writeErrors.join("; ")}` : "",
        ]
          .filter(Boolean)
          .join("\n");
        const safeSummary = redactSecrets([baseText, extraNotes].filter(Boolean).join("\n\n")).slice(0, 4000);

        const expectedDiskWrites =
          canProposeFiles &&
          task.writePaths.length > 0 &&
          task.assignedAgent !== "architect" &&
          writtenFiles.length === 0;

        if (verifyPassed === false || expectedDiskWrites) {
          const failMsg =
            verifyPassed === false
              ? verifyRunSummary
              : writeErrors[0] || "Implementation agent did not write any requested files to workspace.";
          task.status = "failed";
          task.verificationStage = "failed";
          task.resultSummary = safeSummary;
          task.error = failMsg;
          await updateTaskState(
            task.id,
            { status: "failed", verificationStage: "failed", resultSummary: safeSummary, error: task.error },
            sql,
          );
          const failEv = await appendExecutionEvent(
            {
              runId: run.id,
              taskId: task.id,
              projectId: run.projectId,
              agentId: task.assignedAgent,
              eventType: "task.failed",
              summary: `${agent.name} failed: ${failMsg}`,
            },
            sql,
          );
          opts.onEvent?.({ type: "task.failed", runId: run.id, event: failEv });
          return;
        }

        const stage =
          verifyPassed === true || task.assignedAgent === "code-review" || task.assignedAgent === "security"
            ? "verified"
            : writtenFiles.length > 0
              ? "executed"
              : task.assignedAgent === "testing"
                ? "tested"
                : "generated";
        task.status = "completed";
        task.verificationStage = stage;
        task.resultSummary = safeSummary;
        await updateTaskState(
          task.id,
          {
            status: "completed",
            verificationStage: stage,
            resultSummary: safeSummary,
          },
          sql,
        );

        const doneEv = await appendExecutionEvent(
          {
            runId: run.id,
            taskId: task.id,
            projectId: run.projectId,
            agentId: task.assignedAgent,
            eventType: "task.completed",
            summary: `${agent.name} completed (${completion.provider}/${completion.model}, ${totalNewTokens} tokens${writtenFiles.length ? `, ${writtenFiles.length} file(s) written` : ""})`,
            payload: {
              provider: completion.provider,
              model: completion.model,
              tokens: totalNewTokens,
              costUsd: completion.estimatedCostUsd,
              writtenFiles,
            },
          },
          sql,
        );
        await updateRunState(
          run.id,
          {
            usedIterations: budget.usedIterations,
            usedTokens: budget.usedTokens,
            estimatedCostUsd: budget.estimatedCostUsd,
          },
          sql,
        );
        snapshot = await getRunSnapshotForUser(opts.userId, run.id, sql);
        opts.onEvent?.({ type: "task.completed", runId: run.id, event: doneEv, snapshot });
      }),
    );

    const budgetHit = isBudgetExhausted(budget);
    if (budgetHit.exhausted) {
      await updateRunState(run.id, { status: "paused", errorMessage: budgetHit.reason }, sql);
      break;
    }
  }

  const hasAwaitingApproval = tasks.some((t) => t.status === "awaiting_approval");
  const hasFailures = tasks.some((t) => t.status === "failed");
  const finalStatus = hasAwaitingApproval
    ? "awaiting_approval"
    : hasFailures
      ? "failed"
      : "completed";

  await updateRunState(
    run.id,
    {
      status: finalStatus,
      usedIterations: budget.usedIterations,
      usedTokens: budget.usedTokens,
      estimatedCostUsd: budget.estimatedCostUsd,
      completed: finalStatus === "completed" || finalStatus === "failed",
    },
    sql,
  );

  const finEv = await appendExecutionEvent(
    {
      runId: run.id,
      projectId: run.projectId,
      agentId: "supervisor",
      eventType: finalStatus === "awaiting_approval" ? "run.paused" : finalStatus === "failed" ? "run.failed" : "run.completed",
      summary:
        finalStatus === "awaiting_approval"
          ? "Execution paused pending explicit approval on gated task."
          : finalStatus === "failed"
            ? "Run finished with failed tasks."
            : "All runnable tasks completed via dependency-locked DAG orchestration.",
    },
    sql,
  );

  snapshot = await getRunSnapshotForUser(opts.userId, run.id, sql);
  opts.onEvent?.({
    type:
      finalStatus === "awaiting_approval"
        ? "run.paused"
        : finalStatus === "failed"
          ? "run.failed"
          : "run.completed",
    runId: run.id,
    event: finEv,
    snapshot,
  });

  // Suppress unused import warnings in strict checks
  void randomUUID;
  return snapshot;
}
