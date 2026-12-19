import { existsSync } from "node:fs";
import { z } from "zod";
import {
  detectBlueprintFromInstruction,
  formatBlueprintPromptBlock,
  validateGeneratedProjectSecurity,
} from "../agent-runtime/scaffolder-guard.server.ts";
import { findSpecializedAgent, SPECIALIZED_AGENTS } from "../agents/catalog.ts";
import { AgentIdSchema, type SpecializedAgentId } from "../agents/types.ts";
import { listWorkspaceTree, readWorkspaceFile } from "../file-system/workspace-reader.server.ts";
import { writeWorkspaceFileMutation } from "../file-system/workspace-writer.server.ts";
import {
  executeGatewayCompletion,
  type GatewayKeys,
  type GatewayUserSettingsLike,
} from "../model-gateway/executor.server.ts";
import type { FallbackPolicy, RoutingMode } from "../model-gateway/types.ts";
import {
  indexWorkspaceProject,
  listIndexedFiles,
  retrieveScopedContext,
} from "../project-context/context.server.ts";
import type { SqlClient } from "../projects/projects.server.ts";
import {
  computeApprovalArtifactHash,
  createApprovalRequest,
} from "../security/approvals.server.ts";
import { redactSecrets } from "../security/redact.ts";
import { loadWorkspaceAgentsInstructions } from "../skills/agents-md.server.ts";
import { getSkillRegistry } from "../skills/registry.server.ts";
import {
  runProjectVerification,
  type ProjectVerificationReport,
} from "../verifier/project-verifier.server.ts";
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
    | "run.verified"
    | "run.paused"
    | "run.completed"
    | "run.failed"
    | "run.cancelled";
  runId: string;
  event?: ExecutionEventRecord;
  snapshot?: AgentRunSnapshot;
  verificationReport?: ProjectVerificationReport;
  detail?: string;
}

export interface OrchestrateOptions {
  user: { id: string; email?: string | null; name?: string | null };
  projectId: string;
  instruction: string;
  routingMode: RoutingMode;
  preferredModelId?: string;
  fallbackPolicy?: FallbackPolicy;
  userSettings?: GatewayUserSettingsLike | null;
  roleModels?: Partial<Record<string, string>>;
  taskModels?: Partial<Record<string, string>>;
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

const PlannerTaskSchema = z.object({
  id: z.string().trim().min(1).max(80),
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(4000).optional(),
  assignedAgent: AgentIdSchema,
  modelId: z.string().trim().max(140).nullable().optional(),
  dependsOn: z.array(z.string().trim().min(1)).max(10).optional().default([]),
  writePaths: z.array(z.string().trim().min(1)).max(12).optional().default([]),
});

const PlannerOutputSchema = z.object({
  complexity: z.enum(["low", "medium", "high"]).optional().default("medium"),
  planSummary: z.string().trim().min(1).max(1000).optional(),
  tasks: z.array(PlannerTaskSchema).min(1, "Planner must emit at least one task.").max(10),
});

const APPROVAL_KEYWORDS = /\b(deploy|push|publish|npm install|delete|drop table|migrate production)\b/i;

function taskRequiresHumanApproval(
  agentId: SpecializedAgentId,
  title: string,
  desc: string,
  writePaths: string[],
): boolean {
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

function buildValidatedPlanTasks(
  runId: string,
  rawText: string,
  instruction: string,
  taskModels?: Partial<Record<string, string>>,
):
  | { ok: true; planSummary: string; tasks: (TaskNode & { requiresApproval: boolean })[] }
  | { ok: false; error: string } {
  const rawObj = extractJsonPayload(rawText);
  if (!rawObj) {
    return { ok: false, error: "Planner output did not contain a valid JSON object." };
  }

  const parsed = PlannerOutputSchema.safeParse(rawObj);
  if (!parsed.success) {
    const issueMsg = parsed.error.issues
      .slice(0, 4)
      .map((iss) => `${iss.path.join(".") || "root"}: ${iss.message}`)
      .join("; ");
    return { ok: false, error: `Planner JSON failed schema validation: ${issueMsg}` };
  }

  const idMap = new Map<string, string>();
  const rawTaskIds = parsed.data.tasks.map((t) => t.id);
  const seenRawIds = new Set<string>();
  for (let i = 0; i < parsed.data.tasks.length; i += 1) {
    const rawId = rawTaskIds[i];
    if (seenRawIds.has(rawId)) {
      return { ok: false, error: `Duplicate task id "${rawId}" in planner output.` };
    }
    seenRawIds.add(rawId);
    idMap.set(rawId, `${runId}_task_${i + 1}`);
  }

  const tasks: (TaskNode & { requiresApproval: boolean })[] = [];
  for (let i = 0; i < parsed.data.tasks.length; i += 1) {
    const item = parsed.data.tasks[i];
    const mappedId = idMap.get(item.id)!;
    const mappedDeps: string[] = [];
    for (const depRaw of item.dependsOn) {
      const targetDep = idMap.get(depRaw);
      if (!targetDep) {
        return {
          ok: false,
          error: `Task "${item.id}" references unknown dependency "${depRaw}".`,
        };
      }
      if (targetDep === mappedId) {
        return {
          ok: false,
          error: `Task "${item.id}" cannot depend on itself.`,
        };
      }
      mappedDeps.push(targetDep);
    }

    const description = item.description?.trim() || instruction.slice(0, 500);
    const writePaths = item.writePaths.slice(0, 10);
    const overrideModel = taskModels?.[item.id]?.trim() || taskModels?.[mappedId]?.trim() || null;
    const modelId = overrideModel || item.modelId?.trim() || null;

    tasks.push({
      id: mappedId,
      title: item.title.slice(0, 180),
      description,
      assignedAgent: item.assignedAgent,
      modelId,
      dependsOn: mappedDeps,
      writePaths,
      verificationStage: "planned",
      status: "pending",
      iterationCount: 0,
      maxIterations: 5,
      worktreeBranch: null,
      error: null,
      requiresApproval: taskRequiresHumanApproval(item.assignedAgent, item.title, description, writePaths),
    });
  }

  const graphCheck = validateTaskGraph(tasks);
  if (!graphCheck.valid) {
    return { ok: false, error: `Planner task graph invalid: ${graphCheck.errors.join("; ")}` };
  }

  return {
    ok: true,
    planSummary: parsed.data.planSummary?.trim() || "Supervisor generated execution DAG.",
    tasks,
  };
}

async function failRunDuringPlanning(params: {
  runId: string;
  projectId: string;
  userId: string;
  usedIterations: number;
  usedTokens?: number;
  estimatedCostUsd?: number;
  errDetail: string;
  payload?: Record<string, unknown>;
  sql?: SqlClient;
  emit: (ev: StreamEvent) => void;
}): Promise<AgentRunSnapshot> {
  const safeDetail = redactSecrets(params.errDetail).slice(0, 1000);
  const failEv = await appendExecutionEvent(
    {
      runId: params.runId,
      projectId: params.projectId,
      agentId: "supervisor",
      eventType: "run.failed",
      summary: `Supervisor aborted: ${safeDetail}`,
      payload: params.payload ?? {},
    },
    params.sql,
  );
  await updateRunState(
    params.runId,
    {
      status: "failed",
      usedIterations: params.usedIterations,
      ...(params.usedTokens !== undefined ? { usedTokens: params.usedTokens } : {}),
      ...(params.estimatedCostUsd !== undefined ? { estimatedCostUsd: params.estimatedCostUsd } : {}),
      errorMessage: safeDetail,
      completed: true,
    },
    params.sql,
  );
  const failedSnap = await getRunSnapshotForUser(params.userId, params.runId, params.sql);
  params.emit({
    type: "run.failed",
    runId: params.runId,
    event: failEv,
    snapshot: failedSnap,
    detail: safeDetail,
  });
  return failedSnap;
}

async function loadWorkspaceSkillsAndAgentsContext(
  workspaceRoot: string,
  userId: string,
  instruction: string,
  sql?: SqlClient,
): Promise<{ agentsBlock: string; skillsBlock: string; blueprintBlock: string }> {
  const agentsInstructions = loadWorkspaceAgentsInstructions(workspaceRoot);
  const registry = getSkillRegistry({ workspaceRoot });
  const activeSkills = await registry
    .listSkills({ userId, enabledOnly: true, sqlOverride: sql })
    .catch(() => []);
  const lower = instruction.toLowerCase();
  const matchedSkills = activeSkills
    .filter(
      (s) =>
        s.triggers.some((t) => lower.includes(t.toLowerCase())) ||
        s.tags.some((t) => lower.includes(t.toLowerCase())),
    )
    .slice(0, 3);
  const selectedSkills = matchedSkills.length > 0 ? matchedSkills : activeSkills.slice(0, 2);
  const skillsBlock =
    selectedSkills.length > 0
      ? `ACTIVE SKILLS:\n${selectedSkills
          .map((s) => `### ${s.name} (${s.slug} v${s.version})\n${s.instructions.slice(0, 2000)}`)
          .join("\n\n")}`
      : "";
  const blueprint = detectBlueprintFromInstruction(instruction);
  const blueprintBlock = blueprint ? formatBlueprintPromptBlock(blueprint) : "";
  return {
    agentsBlock: agentsInstructions.wrappedPromptBlock,
    skillsBlock,
    blueprintBlock,
  };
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
      summary: "Supervisor analyzing goal, AGENTS.md, active skills, and workspace context to decompose into an acyclic task DAG.",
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

  const [scoped, wsMeta] = await Promise.all([
    retrieveScopedContext({
      userId: opts.user.id,
      projectId: opts.projectId,
      query: opts.instruction,
      agentScopes: supervisor.memoryScope,
      sqlOverride: sql,
    }).catch(() => ({ contextBlock: "" })),
    loadWorkspaceSkillsAndAgentsContext(workspaceRoot, opts.user.id, opts.instruction, sql),
  ]);

  const contextDigest = [
    summarizeWorkspaceContext(workspaceRoot, opts.activeFilePath),
    scoped.contextBlock,
    wsMeta.agentsBlock,
    wsMeta.skillsBlock,
    wsMeta.blueprintBlock,
  ]
    .filter(Boolean)
    .join("\n\n");
  const agentList = SPECIALIZED_AGENTS.map((a) => `${a.id} (${a.role})`).join(", ");

  const plannerSchemaPrompt =
    `{"complexity":"low"|"medium"|"high","planSummary":"string","tasks":[{"id":"t1","title":"short title","description":"detailed task instructions","assignedAgent":"agent-id","dependsOn":[],"writePaths":["path/file.ts"]}]}`;

  const startedPlanAt = Date.now();
  const supervisorReply = await executeGatewayCompletion({
    messages: [
      {
        role: "system",
        content: [
          supervisor.systemPrompt,
          `Available specialized agent ids: ${agentList}.`,
          "Return ONLY valid JSON (no markdown fences) with shape:",
          plannerSchemaPrompt,
        ].join("\n\n"),
      },
      {
        role: "user",
        content: `User goal: ${opts.instruction}\n\n${contextDigest}`,
      },
    ],
    mode: opts.routingMode,
    preferredModelId: opts.preferredModelId,
    roleId: "supervisor",
    fallbackPolicy: opts.fallbackPolicy,
    userSettings: opts.userSettings ?? (opts.roleModels ? { preferences: { roleModels: opts.roleModels } } : null),
    userId: opts.user.id,
    taskComplexity: "medium",
    keys: opts.keys,
    maxTokens: 3200,
    temperature: 0.2,
    fetchImpl: opts.fetchImpl,
  });

  let totalPlanTokens = supervisorReply.promptTokens + supervisorReply.completionTokens;
  let totalPlanCost = supervisorReply.estimatedCostUsd;
  let planIterations = 1;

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
  } else {
    return failRunDuringPlanning({
      runId: run.id,
      projectId: opts.projectId,
      userId: opts.user.id,
      usedIterations: planIterations,
      errDetail:
        supervisorReply.error ||
        "THRYVEXA AI is not configured yet. Connect an AI provider or local Ollama model to start generating code.",
      payload: { provider: supervisorReply.provider, model: supervisorReply.model },
      sql,
      emit,
    });
  }

  let validation = buildValidatedPlanTasks(run.id, supervisorReply.text, opts.instruction, opts.taskModels);

  // Single structured JSON repair retry if initial planner output fails schema or DAG validation
  if (!validation.ok) {
    const repairStartedAt = Date.now();
    planIterations += 1;
    const repairReply = await executeGatewayCompletion({
      messages: [
        {
          role: "system",
          content: [
            "You repair malformed planner JSON into a valid acyclic task DAG.",
            `Allowed assignedAgent values: ${SPECIALIZED_AGENTS.map((a) => a.id).join(", ")}.`,
            "Return ONLY valid JSON matching:",
            plannerSchemaPrompt,
          ].join("\n\n"),
        },
        {
          role: "user",
          content: [
            `Goal: ${opts.instruction}`,
            `Validation error: ${validation.error}`,
            `Malformed planner output:\n${redactSecrets(supervisorReply.text).slice(0, 3000)}`,
          ].join("\n\n"),
        },
      ],
      mode: opts.routingMode,
      preferredModelId: opts.preferredModelId,
      roleId: "supervisor",
      fallbackPolicy: opts.fallbackPolicy,
      userSettings: opts.userSettings ?? (opts.roleModels ? { preferences: { roleModels: opts.roleModels } } : null),
      userId: opts.user.id,
      taskComplexity: "medium",
      keys: opts.keys,
      maxTokens: 2800,
      temperature: 0.1,
      fetchImpl: opts.fetchImpl,
    });

    totalPlanTokens += repairReply.promptTokens + repairReply.completionTokens;
    totalPlanCost += repairReply.estimatedCostUsd;

    if (repairReply.ok) {
      await recordAgentModelUsage(
        {
          userId: opts.user.id,
          projectId: opts.projectId,
          runId: run.id,
          provider: repairReply.provider,
          modelId: repairReply.model,
          promptTokens: repairReply.promptTokens,
          completionTokens: repairReply.completionTokens,
          estimatedCostUsd: repairReply.estimatedCostUsd,
          latencyMs: Date.now() - repairStartedAt,
        },
        sql,
      );
      validation = buildValidatedPlanTasks(run.id, repairReply.text, opts.instruction, opts.taskModels);
    } else {
      return failRunDuringPlanning({
        runId: run.id,
        projectId: opts.projectId,
        userId: opts.user.id,
        usedIterations: planIterations,
        usedTokens: totalPlanTokens,
        estimatedCostUsd: totalPlanCost,
        errDetail: `Planner output failed validation (${validation.error}) and JSON repair call failed: ${repairReply.error || "unknown error"}`,
        payload: { provider: repairReply.provider, model: repairReply.model },
        sql,
        emit,
      });
    }
  }

  if (!validation.ok) {
    return failRunDuringPlanning({
      runId: run.id,
      projectId: opts.projectId,
      userId: opts.user.id,
      usedIterations: planIterations,
      usedTokens: totalPlanTokens,
      estimatedCostUsd: totalPlanCost,
      errDetail: `Planner failed schema validation after repair retry: ${validation.error}`,
      payload: { provider: supervisorReply.provider, model: supervisorReply.model },
      sql,
      emit,
    });
  }

  const plannedTasks = validation.tasks;
  const savedTasks = await savePlannedTasks(run.id, opts.projectId, plannedTasks, sql);
  const planSummary = redactSecrets(validation.planSummary);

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
        usedTokens: totalPlanTokens,
      },
    },
    sql,
  );

  await updateRunState(
    run.id,
    {
      status: opts.autoExecute === false ? "paused" : "running",
      usedIterations: planIterations,
      usedTokens: totalPlanTokens,
      estimatedCostUsd: totalPlanCost,
    },
    sql,
  );

  let snapshot = await getRunSnapshotForUser(opts.user.id, run.id, sql);
  emit({ type: "run.planned", runId: run.id, event: plannedEv, snapshot });

  if (opts.autoExecute === false) {
    return snapshot;
  }

  const approvalMap = new Map(plannedTasks.map((t) => [t.id, t.requiresApproval]));
  snapshot = await continueAutonomousExecution({
    runId: run.id,
    userId: opts.user.id,
    keys: opts.keys,
    preferredModelId: opts.preferredModelId,
    fallbackPolicy: opts.fallbackPolicy,
    userSettings: opts.userSettings,
    roleModels: opts.roleModels,
    taskModels: opts.taskModels,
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

export async function planOrchestratorRun(
  opts: Partial<OrchestrateOptions> & {
    userId?: string;
    goal?: string;
    userInstruction?: string;
    sql?: SqlClient;
    projectId: string;
    keys: GatewayKeys;
  },
): Promise<AgentRunSnapshot> {
  const user = opts.user ?? { id: opts.userId ?? "" };
  return startAutonomousOrchestration({
    ...opts,
    user,
    projectId: opts.projectId,
    instruction: opts.instruction ?? opts.userInstruction ?? opts.goal ?? "",
    routingMode: opts.routingMode ?? "smart",
    keys: opts.keys,
    sqlOverride: opts.sqlOverride ?? opts.sql,
    autoExecute: opts.autoExecute ?? false,
  });
}

export async function continueAutonomousExecution(opts: {
  runId: string;
  userId: string;
  keys: GatewayKeys;
  preferredModelId?: string;
  fallbackPolicy?: FallbackPolicy;
  userSettings?: GatewayUserSettingsLike | null;
  roleModels?: Partial<Record<string, string>>;
  taskModels?: Partial<Record<string, string>>;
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
    modelId: opts.taskModels?.[t.id]?.trim() || t.modelId || null,
    requiresApproval:
      reqApprovalSet.has(t.id) ||
      t.status === "awaiting_approval" ||
      (!approvedSet.has(t.id) && taskRequiresHumanApproval(t.assignedAgent, t.title, t.description, t.writePaths)),
  }));

  const wsMeta = await loadWorkspaceSkillsAndAgentsContext(
    workspaceRoot,
    opts.userId,
    run.userInstruction,
    sql,
  );
  const mergedSettings: GatewayUserSettingsLike | null =
    opts.userSettings ?? (opts.roleModels ? { preferences: { roleModels: opts.roleModels } } : null);

  await updateRunState(run.id, { status: "running" }, sql);

  const writtenAnyFiles: Array<{ path: string; content: string }> = [];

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
      break;
    }

    const needsApproval = runnable.filter((t) => {
      const full = tasks.find((x) => x.id === t.id);
      return Boolean(full?.requiresApproval && !approvedSet.has(t.id));
    });

    for (const gated of needsApproval) {
      const full = tasks.find((x) => x.id === gated.id)!;
      full.status = "awaiting_approval";
      await updateTaskState(full.id, { status: "awaiting_approval" }, sql);
      const artifactHash = computeApprovalArtifactHash({
        runId: run.id,
        taskId: full.id,
        assignedAgent: full.assignedAgent,
        writePaths: full.writePaths,
      });
      const unifiedApproval = await createApprovalRequest(
        {
          userId: opts.userId,
          projectId: run.projectId,
          source: "loop_engine",
          runId: run.id,
          actionType: `task:${full.assignedAgent}`,
          authorityLevel: full.assignedAgent === "devops" ? 5 : 4,
          target: full.writePaths[0] || full.title,
          payloadPreview: `${full.title}\n${full.description}`.slice(0, 1200),
          artifactHash,
        },
        sql,
      ).catch(() => null);

      const appEv = await appendExecutionEvent(
        {
          runId: run.id,
          taskId: full.id,
          projectId: run.projectId,
          agentId: full.assignedAgent,
          eventType: "task.approval_required",
          summary: `Human approval required before executing ${full.assignedAgent}: ${full.title}`,
          payload: {
            writePaths: full.writePaths,
            approvalId: unifiedApproval?.id ?? null,
          },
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
            summary: `${agent.name} started: ${task.title}${task.modelId ? ` [${task.modelId}]` : ""}`,
          },
          sql,
        );
        opts.onEvent?.({ type: "task.started", runId: run.id, event: startEv });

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
              content: [
                agent.systemPrompt,
                wsMeta.agentsBlock,
                wsMeta.skillsBlock,
                canProposeFiles ? wsMeta.blueprintBlock : "",
                toolDirective,
              ]
                .filter(Boolean)
                .join("\n\n"),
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
          taskModelId: task.modelId,
          roleId: task.assignedAgent,
          preferredModelId: opts.preferredModelId || agent.preferredModelId,
          fallbackPolicy: opts.fallbackPolicy,
          userSettings: mergedSettings,
          userId: opts.userId,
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
          const candidateFilesToScan: Array<{ path: string; content: string }> = [];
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
            candidateFilesToScan.push({ path: rel, content: fileObj.content });
          }

          const secReport = candidateFilesToScan.length > 0
            ? validateGeneratedProjectSecurity(candidateFilesToScan)
            : null;
          if (secReport && !secReport.ok) {
            for (const finding of secReport.findings.filter((f) => f.severity !== "medium").slice(0, 5)) {
              writeErrors.push(`Security guard [${finding.ruleId}] ${finding.file}:${finding.line}: ${finding.message}`);
            }
          }

          for (const candidate of candidateFilesToScan) {
            try {
              const mutation = await writeWorkspaceFileMutation({
                userId: opts.userId,
                projectId: run.projectId,
                workspaceRoot,
                path: candidate.path,
                content: candidate.content,
                agentId: task.assignedAgent,
                runId: run.id,
                taskId: task.id,
                sqlOverride: sql,
              });
              writtenFiles.push({ path: mutation.file.path, changeSetId: mutation.changeSet.id });
              writtenAnyFiles.push({ path: mutation.file.path, content: candidate.content });
            } catch (err) {
              writeErrors.push(redactSecrets(err instanceof Error ? err.message : `Failed writing ${candidate.path}`));
            }
          }
        }

        let verifyRunSummary = "";
        let verifyPassed: boolean | null = null;
        if (task.assignedAgent === "testing" || task.assignedAgent === "security") {
          const explicitCmd =
            typeof parsedAction?.verifyCommand === "string" && parsedAction.verifyCommand.trim()
              ? parsedAction.verifyCommand.trim()
              : undefined;
          const checksToRun: Array<"typecheck" | "lint" | "test" | "build" | "security"> =
            task.assignedAgent === "security"
              ? ["security"]
              : ["typecheck", "lint", "test", "security"];
          const verReport = await runProjectVerification(workspaceRoot, {
            checks: checksToRun,
            explicitCommands: explicitCmd ? { test: explicitCmd } : undefined,
            timeoutMs: 30_000,
          });
          verifyPassed = verReport.ok;
          verifyRunSummary = verReport.summary;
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

  let verificationReport: ProjectVerificationReport | undefined;
  const hasAwaitingApproval = tasks.some((t) => t.status === "awaiting_approval");
  let hasFailures = tasks.some((t) => t.status === "failed");

  // Run deterministic project verification after file mutations complete
  if (!hasAwaitingApproval && !hasFailures && writtenAnyFiles.length > 0 && existsSync(workspaceRoot)) {
    verificationReport = await runProjectVerification(workspaceRoot, {
      checks: ["typecheck", "lint", "test", "build", "security"],
      timeoutMs: 45_000,
    });
    const verEv = await appendExecutionEvent(
      {
        runId: run.id,
        projectId: run.projectId,
        agentId: "testing",
        eventType: "run.verified",
        summary: verificationReport.summary,
        payload: {
          ok: verificationReport.ok,
          snapshotHash: verificationReport.snapshotHash,
          diagnosticsCount: verificationReport.diagnostics.length,
        },
      },
      sql,
    );
    opts.onEvent?.({
      type: "run.verified",
      runId: run.id,
      event: verEv,
      verificationReport,
      detail: verificationReport.summary,
    });
    if (!verificationReport.ok) {
      hasFailures = true;
    }
  }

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
      ...(verificationReport && !verificationReport.ok ? { errorMessage: verificationReport.summary } : {}),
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
            ? verificationReport && !verificationReport.ok
              ? verificationReport.summary
              : "Run finished with failed tasks."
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
    verificationReport,
  });

  return snapshot;
}
