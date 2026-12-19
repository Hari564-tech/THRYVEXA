import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { z } from "zod";
import { findSpecializedAgent, SPECIALIZED_AGENTS } from "../agents/catalog.ts";
import { AgentIdSchema, type SpecializedAgentId } from "../agents/types.ts";
import {
  executeGatewayCompletion,
  type GatewayKeys,
  type GatewayUserSettingsLike,
} from "../model-gateway/executor.server.ts";
import type { FallbackPolicy, RoutingMode } from "../model-gateway/types.ts";
import { scheduleReadyTasks, validateTaskGraph } from "../orchestrator/dag.ts";
import {
  appendExecutionEvent,
  createAgentRunRecord,
  ensureOrchestrationProject,
  getRunSnapshotForUser,
  recordAgentModelUsage,
  savePlannedTasks,
  updateRunState,
  updateTaskState,
  type AgentRunRecord,
  type ExecutionEventRecord,
  type PersistedTaskRecord,
} from "../orchestrator/runs.server.ts";
import type { TaskNode, VerificationBreakdown } from "../orchestrator/types.ts";
import { ProjectNotFoundError, type SqlClient } from "../projects/projects.server.ts";
import {
  createApprovalRequest,
  listApprovalRequests,
} from "../security/approvals.server.ts";
import { resolveSafeWorkspacePath } from "../security/path-guard.ts";
import { redactSecrets } from "../security/redact.ts";
import type { ApprovalRecord } from "../shared/contracts.ts";
import { buildAndPersistLoopContext } from "./context-engine.server.ts";
import { classifyLoopType, DEFAULT_CONSERVATIVE_BUDGETS, getLoopContract } from "./contracts.ts";
import { runTargetedLoopRepair } from "./repair-controller.server.ts";
import { runIndependentLoopReview } from "./reviewer.server.ts";
import {
  assertTransitionPhase,
  buildFailureFingerprint,
  evaluateStopConditions,
  mapLoopPhaseToLegacyStatus,
} from "./state-machine.ts";
import {
  AciApprovalRequiredError,
  AciToolNameSchema,
  executeAciTool,
  listAvailableLoopTools,
} from "./tool-gateway.server.ts";
import type {
  AuthorityLevel,
  LoopApprovalRecord,
  LoopBudgetConfig,
  LoopBudgetCounters,
  LoopContextSnapshot,
  LoopContract,
  LoopDeliveryRecord,
  LoopDeliveryState,
  LoopObservationRecord,
  LoopPhase,
  LoopQualityMetrics,
  LoopReviewRecord,
  LoopType,
  LoopVerificationRecord,
  TriggerSource,
} from "./types.ts";
import { runIndependentVerification } from "./verifier.server.ts";

export interface LoopStreamEvent {
  type:
    | "loop.phase"
    | "loop.context"
    | "loop.planned"
    | "loop.task_started"
    | "loop.observation"
    | "loop.task_completed"
    | "loop.task_failed"
    | "loop.verification"
    | "loop.repair"
    | "loop.review"
    | "loop.approval_required"
    | "loop.delivery";
  runId: string;
  phase: LoopPhase;
  detail?: string;
  detailPayload?: Record<string, unknown>;
}

export interface LoopRunExtended extends AgentRunRecord {
  loopType: LoopType;
  loopPhase: LoopPhase;
  triggerSource: TriggerSource;
  authorityLevel: AuthorityLevel;
  contextSnapshotId: string | null;
  stopReason: string | null;
  deliveryStatus: LoopDeliveryState | null;
  budget: LoopBudgetConfig;
}

export interface LoopRunDetail {
  run: LoopRunExtended;
  contract: LoopContract;
  context: LoopContextSnapshot | null;
  tasks: PersistedTaskRecord[];
  dependencies: { taskId: string; dependsOnTaskId: string }[];
  events: ExecutionEventRecord[];
  observations: LoopObservationRecord[];
  verifications: LoopVerificationRecord[];
  approvals: LoopApprovalRecord[];
  unifiedApprovals?: ApprovalRecord[];
  review: LoopReviewRecord | null;
  delivery: LoopDeliveryRecord | null;
  verification: VerificationBreakdown;
}

export interface StartLoopRunOptions {
  user: { id: string; email?: string | null; name?: string | null };
  projectId?: string;
  objective: string;
  loopType?: LoopType;
  triggerSource?: TriggerSource;
  routingMode?: RoutingMode;
  preferredModelId?: string;
  fallbackPolicy?: FallbackPolicy;
  userSettings?: GatewayUserSettingsLike | null;
  taskModels?: Partial<Record<string, string>>;
  mcpServerIds?: string[];
  activeFilePath?: string;
  maxAuthorityLevel?: AuthorityLevel;
  budgetOverrides?: Partial<LoopBudgetConfig>;
  keys: GatewayKeys;
  workspaceRoot: string;
  sqlOverride?: SqlClient;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  autoExecute?: boolean;
  explicitTestCommand?: string;
  onEvent?: (ev: LoopStreamEvent) => void;
}

async function resolveSql(sqlOverride?: SqlClient): Promise<SqlClient> {
  if (sqlOverride) return sqlOverride;
  const { getSql } = await import("../../lib/db.ts");
  return getSql();
}

export function hasConfiguredAiProvider(keys: GatewayKeys, preferredModelId?: string): boolean {
  if (preferredModelId?.startsWith("ollama/")) return true;
  return Boolean(
    keys.openrouterKey?.trim() ||
      keys.openaiKey?.trim() ||
      keys.anthropicKey?.trim() ||
      keys.groqKey?.trim() ||
      keys.geminiKey?.trim() ||
      keys.deepseekKey?.trim() ||
      keys.mistralKey?.trim() ||
      keys.xaiKey?.trim() ||
      keys.togetherKey?.trim() ||
      keys.fireworksKey?.trim() ||
      keys.perplexityKey?.trim() ||
      keys.cohereKey?.trim() ||
      keys.customBaseUrl?.trim(),
  );
}

function parseJsonObj(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw === "string") {
    try {
      const p = JSON.parse(raw) as unknown;
      if (p && typeof p === "object" && !Array.isArray(p)) return p as Record<string, unknown>;
    } catch {
      /* ignore */
    }
  }
  return {};
}

function parseJsonArr(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === "string") {
    try {
      const p = JSON.parse(raw) as unknown;
      return Array.isArray(p) ? p : [];
    } catch {
      return [];
    }
  }
  return [];
}

function iso(v: unknown): string {
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "string" && v) return v;
  return new Date().toISOString();
}

function currentTargetHash(workspaceRoot: string, target: string): string {
  try {
    const safe = resolveSafeWorkspacePath(workspaceRoot, target);
    if (!existsSync(safe.absolutePath)) return "missing";
    return createHash("sha256").update(readFileSync(safe.absolutePath)).digest("hex");
  } catch {
    return target === "*" || target === "push_changes" || target === "deploy" ? "no-target" : "unreadable";
  }
}

async function setLoopPhase(opts: {
  runId: string;
  projectId: string;
  from: LoopPhase;
  to: LoopPhase;
  summary: string;
  stopReason?: string | null;
  deliveryStatus?: LoopDeliveryState | null;
  sqlOverride?: SqlClient;
  onEvent?: (ev: LoopStreamEvent) => void;
}): Promise<LoopPhase> {
  const next = assertTransitionPhase(opts.from, opts.to);
  const sql = await resolveSql(opts.sqlOverride);
  const legacyStatus = mapLoopPhaseToLegacyStatus(next);
  const isTerminal =
    next === "COMPLETED" || next === "COMPLETED_WITH_WARNINGS" || next === "BLOCKED" || next === "FAILED" || next === "CANCELLED";

  await sql.query(
    `update ide_agent_runs
        set loop_phase = $1,
            status = $2,
            stop_reason = coalesce($3, stop_reason),
            delivery_status = coalesce($4, delivery_status),
            completed_at = case when $5 then now() else completed_at end
      where id = $6`,
    [next, legacyStatus, opts.stopReason ?? null, opts.deliveryStatus ?? null, isTerminal, opts.runId],
  );

  await appendExecutionEvent(
    {
      runId: opts.runId,
      projectId: opts.projectId,
      agentId: "supervisor",
      eventType: `loop.${next.toLowerCase()}`,
      summary: opts.summary,
      payload: { fromPhase: opts.from, toPhase: next, stopReason: opts.stopReason ?? null },
    },
    sql,
  );

  opts.onEvent?.({ type: "loop.phase", runId: opts.runId, phase: next, detail: opts.summary });
  return next;
}

async function persistDeliveryReport(opts: {
  runId: string;
  projectId: string;
  deliveryState: LoopDeliveryState;
  summary: string;
  changedFiles: Array<{ path: string; op: string; sha256?: string | null }>;
  verifications: LoopVerificationRecord[];
  review: LoopReviewRecord | null;
  unresolvedRisks: string[];
  sqlOverride?: SqlClient;
}): Promise<LoopDeliveryRecord> {
  const sql = await resolveSql(opts.sqlOverride);
  const fresh = opts.verifications.filter((v) => !v.stale);
  const verSummary = {
    total: fresh.length,
    passed: fresh.filter((v) => v.passed).length,
    failed: fresh.filter((v) => !v.passed).length,
    stale: opts.verifications.filter((v) => v.stale).length,
  };
  const revSummary = opts.review
    ? { verdict: opts.review.verdict, findingsCount: opts.review.findings.length }
    : null;

  const id = `del_${randomUUID()}`;
  const createdAt = new Date().toISOString();
  await sql.query(
    `insert into ide_loop_deliveries
       (id, run_id, project_id, delivery_state, summary, changed_files, verification_summary, review_summary, unresolved_risks)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      id,
      opts.runId,
      opts.projectId,
      opts.deliveryState,
      redactSecrets(opts.summary).slice(0, 2000),
      JSON.stringify(opts.changedFiles),
      JSON.stringify(verSummary),
      JSON.stringify(revSummary ?? {}),
      JSON.stringify(opts.unresolvedRisks.slice(0, 15)),
    ],
  );
  await sql.query(`update ide_agent_runs set delivery_status = $1 where id = $2`, [opts.deliveryState, opts.runId]);

  return {
    id,
    runId: opts.runId,
    projectId: opts.projectId,
    deliveryState: opts.deliveryState,
    summary: redactSecrets(opts.summary),
    changedFiles: opts.changedFiles,
    verificationSummary: verSummary,
    reviewSummary: revSummary,
    unresolvedRisks: opts.unresolvedRisks,
    createdAt,
  };
}

function parsePlanJson(raw: string): Record<string, unknown> | null {
  const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  const s = cleaned.indexOf("{");
  const e = cleaned.lastIndexOf("}");
  if (s === -1 || e <= s) return null;
  try {
    const parsed = JSON.parse(cleaned.slice(s, e + 1)) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const LoopPlannerTaskSchema = z.object({
  id: z.string().trim().min(1).max(80),
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(4000).optional(),
  assignedAgent: AgentIdSchema,
  modelId: z.string().trim().max(140).nullable().optional(),
  dependsOn: z.array(z.string().trim().min(1)).max(10).optional().default([]),
  writePaths: z.array(z.string().trim().min(1)).max(12).optional().default([]),
});

const LoopPlannerOutputSchema = z.object({
  planSummary: z.string().trim().min(1).max(1000).optional(),
  acceptanceCriteria: z.array(z.string()).max(20).optional().default([]),
  tasks: z.array(LoopPlannerTaskSchema).min(1, "Planner must emit at least one task.").max(12),
});

function extractTaskToolCalls(raw: string): Array<{ name: string; args: Record<string, unknown> }> {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const namedRegex = /<tool_call\s+name=["']?([a-zA-Z0-9_.-]+)["']?\s*>([\s\S]*?)<\/tool_call>/gi;
  let nm: RegExpExecArray | null;
  while ((nm = namedRegex.exec(raw)) !== null) {
    const toolName = nm[1]?.trim() ?? "";
    const isDynamic = toolName.startsWith("mcp__") || toolName.startsWith("plugin__");
    if (!isDynamic && !AciToolNameSchema.safeParse(toolName).success) continue;
    let parsedArgs: Record<string, unknown> = {};
    const body = (nm[2] ?? "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
    if (body) {
      try {
        const obj = JSON.parse(body) as unknown;
        if (obj && typeof obj === "object" && !Array.isArray(obj)) {
          parsedArgs = obj as Record<string, unknown>;
        }
      } catch {
        continue;
      }
    }
    calls.push({ name: toolName, args: parsedArgs });
  }
  if (calls.length > 0) return calls;

  const regex = /<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/gi;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(raw)) !== null) {
    try {
      const parsed = JSON.parse(m[1]) as { name?: unknown; args?: unknown };
      const toolName = typeof parsed.name === "string" ? parsed.name.trim() : "";
      const isDynamic = toolName.startsWith("mcp__") || toolName.startsWith("plugin__");
      if (isDynamic || AciToolNameSchema.safeParse(toolName).success) {
        calls.push({
          name: toolName,
          args:
            parsed.args && typeof parsed.args === "object" && !Array.isArray(parsed.args)
              ? (parsed.args as Record<string, unknown>)
              : {},
        });
      }
    } catch {
      /* ignore malformed block */
    }
  }
  return calls;
}

function validateAndNormalizeLoopTasks(
  runId: string,
  parsed: Record<string, unknown> | null,
  objective: string,
  maxTaskCount: number,
  taskModels?: Partial<Record<string, string>>,
):
  | { ok: true; planSummary: string; tasks: (TaskNode & { requiresApproval: boolean })[] }
  | { ok: false; error: string } {
  if (!parsed) {
    return { ok: false, error: "Planner output did not contain a valid JSON object." };
  }
  const validated = LoopPlannerOutputSchema.safeParse(parsed);
  if (!validated.success) {
    const issueMsg = validated.error.issues
      .slice(0, 4)
      .map((iss) => `${iss.path.join(".") || "root"}: ${iss.message}`)
      .join("; ");
    return { ok: false, error: `Loop planner JSON failed schema validation: ${issueMsg}` };
  }

  const rawTasks = validated.data.tasks.slice(0, maxTaskCount);
  const idMap = new Map<string, string>();
  const seenIds = new Set<string>();
  for (let i = 0; i < rawTasks.length; i += 1) {
    const rawId = rawTasks[i].id;
    if (seenIds.has(rawId)) {
      return { ok: false, error: `Duplicate task id "${rawId}" in loop plan.` };
    }
    seenIds.add(rawId);
    idMap.set(rawId, `${runId}_task_${i + 1}`);
  }

  const mapped: (TaskNode & { requiresApproval: boolean })[] = [];
  for (let i = 0; i < rawTasks.length; i += 1) {
    const item = rawTasks[i];
    const mappedId = idMap.get(item.id)!;
    const deps: string[] = [];
    for (const depRaw of item.dependsOn) {
      const target = idMap.get(depRaw);
      if (!target) {
        return { ok: false, error: `Task "${item.id}" depends on unknown task "${depRaw}".` };
      }
      if (target === mappedId) {
        return { ok: false, error: `Task "${item.id}" cannot depend on itself.` };
      }
      deps.push(target);
    }
    const modelId =
      taskModels?.[item.id]?.trim() ||
      taskModels?.[mappedId]?.trim() ||
      item.modelId?.trim() ||
      null;
    mapped.push({
      id: mappedId,
      title: item.title.slice(0, 180),
      description: item.description?.trim().slice(0, 2000) || objective.slice(0, 600),
      assignedAgent: item.assignedAgent,
      modelId,
      dependsOn: deps,
      writePaths: item.writePaths.slice(0, 10),
      verificationStage: "planned",
      status: "pending",
      iterationCount: 0,
      maxIterations: 4,
      worktreeBranch: null,
      error: null,
      requiresApproval: item.assignedAgent === "devops",
    });
  }

  const graphCheck = validateTaskGraph(mapped);
  if (!graphCheck.valid) {
    return { ok: false, error: `Loop task graph invalid: ${graphCheck.errors.join("; ")}` };
  }

  return {
    ok: true,
    planSummary: validated.data.planSummary?.trim() || `Generated ${mapped.length}-task execution DAG.`,
    tasks: mapped,
  };
}

export async function startLoopRun(opts: StartLoopRunOptions): Promise<LoopRunDetail> {
  const sql = await resolveSql(opts.sqlOverride);
  const objective = opts.objective.trim();
  const triggerSource: TriggerSource = opts.triggerSource ?? "user_objective";
  const loopType: LoopType = opts.loopType ?? classifyLoopType(objective, triggerSource);
  const contract = getLoopContract(loopType);
  const budget: LoopBudgetConfig = {
    ...DEFAULT_CONSERVATIVE_BUDGETS,
    ...contract.defaultBudgets,
    ...(opts.budgetOverrides ?? {}),
  };
  const authorityLevel: AuthorityLevel = opts.maxAuthorityLevel ?? contract.maxAuthorityLevel;
  const routingMode: RoutingMode = opts.routingMode ?? "smart";

  const project = await ensureOrchestrationProject(opts.user, opts.projectId, sql);
  const run = await createAgentRunRecord(
    {
      projectId: project.id,
      ownerId: opts.user.id,
      instruction: objective,
      routingMode,
      maxIterations: budget.maxIterations,
      maxTokens: budget.maxTokens,
    },
    sql,
  );

  await sql.query(
    `update ide_agent_runs
        set loop_type = $1,
            loop_phase = 'CREATED',
            trigger_source = $2,
            authority_level = $3,
            budget_json = $4
      where id = $5`,
    [loopType, triggerSource, authorityLevel, JSON.stringify(budget), run.id],
  );
  await appendExecutionEvent(
    {
      runId: run.id,
      projectId: project.id,
      agentId: "supervisor",
      eventType: "loop.created",
      summary: `Created ${contract.title} (Authority Level ${authorityLevel}).`,
      payload: { loopType, triggerSource, budget },
    },
    sql,
  );

  let phase: LoopPhase = "CREATED";

  // Hard rule: never fake AI work when no provider/Ollama is configured.
  if (!hasConfiguredAiProvider(opts.keys, opts.preferredModelId)) {
    const reason = "THRYVEXA AI is not configured yet. Connect OpenRouter, another provider key, or local Ollama to run the Loop Engine.";
    phase = await setLoopPhase({
      runId: run.id,
      projectId: project.id,
      from: phase,
      to: "BLOCKED",
      summary: reason,
      stopReason: "AI_NOT_CONFIGURED",
      deliveryStatus: "blocked",
      sqlOverride: sql,
      onEvent: opts.onEvent,
    });
    await persistDeliveryReport({
      runId: run.id,
      projectId: project.id,
      deliveryState: "blocked",
      summary: reason,
      changedFiles: [],
      verifications: [],
      review: null,
      unresolvedRisks: ["No configured AI provider credentials or local Ollama endpoint detected."],
      sqlOverride: sql,
    });
    return getLoopRunDetail(opts.user.id, run.id, sql);
  }

  // Stage 2: CONTEXT_BUILDING
  phase = await setLoopPhase({
    runId: run.id,
    projectId: project.id,
    from: phase,
    to: "CONTEXT_BUILDING",
    summary: "Building workspace snapshot, detecting framework, Git state, and SHA-256 file hashes.",
    sqlOverride: sql,
    onEvent: opts.onEvent,
  });

  const contextSnap = await buildAndPersistLoopContext({
    runId: run.id,
    projectId: project.id,
    ownerId: opts.user.id,
    workspaceRoot: opts.workspaceRoot,
    objective,
    activeFilePath: opts.activeFilePath,
    sqlOverride: sql,
  });
  opts.onEvent?.({
    type: "loop.context",
    runId: run.id,
    phase,
    detail: `Indexed ${Object.keys(contextSnap.fileHashes).length} files (${contextSnap.framework}).`,
  });

  // Stage 3: PLANNING
  phase = await setLoopPhase({
    runId: run.id,
    projectId: project.id,
    from: phase,
    to: "PLANNING",
    summary: "Decomposing engineering objective into a dependency-aware task DAG.",
    sqlOverride: sql,
    onEvent: opts.onEvent,
  });

  const planner = findSpecializedAgent("supervisor");
  const agentList = SPECIALIZED_AGENTS.map((a) => `${a.id} (${a.role})`).join(", ");
  const planStartedAt = Date.now();
  const planReply = await executeGatewayCompletion({
    messages: [
      {
        role: "system",
        content: [
          planner.systemPrompt,
          `Loop Contract: ${contract.title} (maxAuthorityLevel=${authorityLevel}).`,
          `Available agent IDs: ${agentList}.`,
          "Return ONLY valid JSON with shape:",
          '{"planSummary":"concise engineering plan","acceptanceCriteria":["criterion"],"tasks":[{"id":"t1","title":"task title","description":"exact actions","assignedAgent":"agent-id","dependsOn":[],"writePaths":["path/file.ts"]}]}',
        ].join("\n\n"),
      },
      {
        role: "user",
        content: `Objective: ${objective}\n\nRepository Context Snapshot (${contextSnap.framework}):\n${contextSnap.summaryMarkdown}`,
      },
    ],
    mode: routingMode,
    roleId: "supervisor",
    preferredModelId: opts.preferredModelId,
    fallbackPolicy: opts.fallbackPolicy,
    userSettings: opts.userSettings,
    userId: opts.user.id,
    taskComplexity: "medium",
    keys: opts.keys,
    maxTokens: 2800,
    temperature: 0.2,
    fetchImpl: opts.fetchImpl,
  });

  let planTokens = planReply.promptTokens + planReply.completionTokens;
  let planIterations = 1;
  if (planReply.ok) {
    await recordAgentModelUsage(
      {
        userId: opts.user.id,
        projectId: project.id,
        runId: run.id,
        provider: planReply.provider,
        modelId: planReply.model,
        promptTokens: planReply.promptTokens,
        completionTokens: planReply.completionTokens,
        estimatedCostUsd: planReply.estimatedCostUsd,
        latencyMs: Date.now() - planStartedAt,
      },
      sql,
    );
    await updateRunState(run.id, { usedIterations: planIterations, usedTokens: planTokens, estimatedCostUsd: planReply.estimatedCostUsd }, sql);
  } else {
    const reason = redactSecrets(planReply.error || "Planner failed to communicate with configured AI provider.");
    await setLoopPhase({
      runId: run.id,
      projectId: project.id,
      from: phase,
      to: "BLOCKED",
      summary: reason,
      stopReason: "PLANNER_PROVIDER_ERROR",
      deliveryStatus: "blocked",
      sqlOverride: sql,
      onEvent: opts.onEvent,
    });
    await persistDeliveryReport({
      runId: run.id,
      projectId: project.id,
      deliveryState: "blocked",
      summary: reason,
      changedFiles: [],
      verifications: [],
      review: null,
      unresolvedRisks: [reason],
      sqlOverride: sql,
    });
    return getLoopRunDetail(opts.user.id, run.id, sql);
  }

  let parsedPlan = parsePlanJson(planReply.text);
  let planValidation = validateAndNormalizeLoopTasks(
    run.id,
    parsedPlan,
    objective,
    budget.maxTaskCount,
    opts.taskModels,
  );

  // Single structured JSON repair prompt if planner output fails schema/DAG validation
  if (!planValidation.ok) {
    const repairStartedAt = Date.now();
    planIterations += 1;
    const repairReply = await executeGatewayCompletion({
      messages: [
        {
          role: "system",
          content: [
            "You repair malformed planner JSON into a valid acyclic task DAG.",
            `Allowed assignedAgent values: ${SPECIALIZED_AGENTS.map((a) => a.id).join(", ")}.`,
            'Return ONLY valid JSON: {"planSummary":"concise engineering plan","acceptanceCriteria":["criterion"],"tasks":[{"id":"t1","title":"task title","description":"exact actions","assignedAgent":"agent-id","dependsOn":[],"writePaths":["path/file.ts"]}]}',
          ].join("\n\n"),
        },
        {
          role: "user",
          content: [
            `Objective: ${objective}`,
            `Validation error: ${planValidation.error}`,
            `Malformed output:\n${redactSecrets(planReply.text).slice(0, 3000)}`,
          ].join("\n\n"),
        },
      ],
      mode: routingMode,
      roleId: "supervisor",
      preferredModelId: opts.preferredModelId,
      fallbackPolicy: opts.fallbackPolicy,
      userSettings: opts.userSettings,
      userId: opts.user.id,
      taskComplexity: "medium",
      keys: opts.keys,
      maxTokens: 2600,
      temperature: 0.1,
      fetchImpl: opts.fetchImpl,
    });

    planTokens += repairReply.promptTokens + repairReply.completionTokens;
    if (repairReply.ok) {
      await recordAgentModelUsage(
        {
          userId: opts.user.id,
          projectId: project.id,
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
      parsedPlan = parsePlanJson(repairReply.text);
      planValidation = validateAndNormalizeLoopTasks(
        run.id,
        parsedPlan,
        objective,
        budget.maxTaskCount,
        opts.taskModels,
      );
    }
    await updateRunState(run.id, { usedIterations: planIterations, usedTokens: planTokens }, sql);
  }

  if (!planValidation.ok) {
    const failReason = `Loop planner failed schema validation after repair retry: ${planValidation.error}`;
    await setLoopPhase({
      runId: run.id,
      projectId: project.id,
      from: phase,
      to: "FAILED",
      summary: failReason,
      stopReason: "PLANNER_SCHEMA_INVALID",
      deliveryStatus: "failed",
      sqlOverride: sql,
      onEvent: opts.onEvent,
    });
    await persistDeliveryReport({
      runId: run.id,
      projectId: project.id,
      deliveryState: "failed",
      summary: failReason,
      changedFiles: [],
      verifications: [],
      review: null,
      unresolvedRisks: [failReason],
      sqlOverride: sql,
    });
    return getLoopRunDetail(opts.user.id, run.id, sql);
  }

  const plannedTasks = planValidation.tasks;
  await savePlannedTasks(run.id, project.id, plannedTasks, sql);

  const planSummary = redactSecrets(planValidation.planSummary);

  phase = await setLoopPhase({
    runId: run.id,
    projectId: project.id,
    from: phase,
    to: "PLAN_REVIEW",
    summary: `Validated acyclic DAG (${plannedTasks.length} tasks).`,
    sqlOverride: sql,
    onEvent: opts.onEvent,
  });

  phase = await setLoopPhase({
    runId: run.id,
    projectId: project.id,
    from: phase,
    to: "READY",
    summary: planSummary,
    sqlOverride: sql,
    onEvent: opts.onEvent,
  });
  opts.onEvent?.({ type: "loop.planned", runId: run.id, phase, detail: planSummary });

  if (opts.autoExecute === false) {
    return getLoopRunDetail(opts.user.id, run.id, sql);
  }

  return executeLoopRunLifecycle({
    runId: run.id,
    userId: opts.user.id,
    workspaceRoot: opts.workspaceRoot,
    keys: opts.keys,
    routingMode,
    preferredModelId: opts.preferredModelId,
    fallbackPolicy: opts.fallbackPolicy,
    userSettings: opts.userSettings,
    taskModels: opts.taskModels,
    mcpServerIds: opts.mcpServerIds,
    explicitTestCommand: opts.explicitTestCommand,
    signal: opts.signal,
    sqlOverride: sql,
    fetchImpl: opts.fetchImpl,
    onEvent: opts.onEvent,
  });
}

export async function executeLoopRunLifecycle(opts: {
  runId: string;
  userId: string;
  workspaceRoot: string;
  keys: GatewayKeys;
  routingMode?: RoutingMode;
  preferredModelId?: string;
  fallbackPolicy?: FallbackPolicy;
  userSettings?: GatewayUserSettingsLike | null;
  taskModels?: Partial<Record<string, string>>;
  mcpServerIds?: string[];
  explicitTestCommand?: string;
  signal?: AbortSignal;
  sqlOverride?: SqlClient;
  fetchImpl?: typeof fetch;
  onEvent?: (ev: LoopStreamEvent) => void;
}): Promise<LoopRunDetail> {
  const sql = await resolveSql(opts.sqlOverride);
  const detail = await getLoopRunDetail(opts.userId, opts.runId, sql);
  let phase: LoopPhase = detail.run.loopPhase;
  const budget = detail.run.budget;
  const contract = detail.contract;
  const routingMode = opts.routingMode ?? (detail.run.routingMode as RoutingMode) ?? "smart";

  const counters: LoopBudgetCounters = {
    usedIterations: detail.run.usedIterations,
    usedTokens: detail.run.usedTokens,
    usedToolCalls: detail.observations.length,
    repairAttempts: 0,
    repeatedIdenticalFailures: 0,
    lastFailureFingerprint: null,
    zeroDiffTurns: 0,
    startedAtMs: new Date(detail.run.startedAt).getTime(),
  };

  // Load approved hash-bound approvals from both ide_loop_approvals and unified ide_approval_requests
  const approvedMap = new Map<string, string>();
  for (const app of detail.approvals) {
    if (app.status === "approved") {
      approvedMap.set(`${app.actionType}:${app.target}`, app.artifactHash);
      approvedMap.set(app.actionType, app.artifactHash);
    }
  }
  for (const uapp of detail.unifiedApprovals ?? []) {
    if (uapp.status === "approved") {
      approvedMap.set(`${uapp.actionType}:${uapp.target}`, uapp.artifactHash);
      approvedMap.set(uapp.actionType, uapp.artifactHash);
    }
  }

  const availableTools = await listAvailableLoopTools({
    userId: opts.userId,
    mcpServerIds: opts.mcpServerIds,
    maxAuthorityLevel: detail.run.authorityLevel,
    sqlOverride: sql,
    fetchImpl: opts.fetchImpl,
  }).catch(() => []);
  const externalToolLines = availableTools
    .filter((t) => t.kind !== "aci")
    .slice(0, 20)
    .map((t) => `- ${t.name}: ${t.description}`);

  const changedFilesMap = new Map<string, { path: string; op: string }>();
  const tasks = detail.tasks.map((t) => ({
    ...t,
    modelId: opts.taskModels?.[t.id]?.trim() || t.modelId || null,
  }));

  // Stage 4-6: SCHEDULE -> EXECUTE -> OBSERVE
  while (true) {
    if (opts.signal?.aborted) {
      phase = await setLoopPhase({
        runId: detail.run.id,
        projectId: detail.run.projectId,
        from: phase,
        to: "CANCELLED",
        summary: "Run cancelled by user signal.",
        stopReason: "CANCELLED_BY_USER",
        sqlOverride: sql,
        onEvent: opts.onEvent,
      });
      return getLoopRunDetail(opts.userId, detail.run.id, sql);
    }

    const pendingOrReady = tasks.filter((t) => t.status === "pending" || t.status === "ready");
    if (pendingOrReady.length === 0) break;

    const stopCheck = evaluateStopConditions(budget, counters);
    if (stopCheck.stop && stopCheck.targetPhase) {
      phase = await setLoopPhase({
        runId: detail.run.id,
        projectId: detail.run.projectId,
        from: phase,
        to: stopCheck.targetPhase,
        summary: stopCheck.reason || "Loop stop condition triggered.",
        stopReason: stopCheck.reason || "STOP_CONDITION",
        deliveryStatus: stopCheck.targetPhase === "FAILED" ? "failed" : stopCheck.targetPhase === "BLOCKED" ? "blocked" : null,
        sqlOverride: sql,
        onEvent: opts.onEvent,
      });
      if (stopCheck.targetPhase !== "PAUSED") {
        await persistDeliveryReport({
          runId: detail.run.id,
          projectId: detail.run.projectId,
          deliveryState: stopCheck.targetPhase === "FAILED" ? "failed" : "blocked",
          summary: stopCheck.reason || "Stopped by safety budget.",
          changedFiles: [...changedFilesMap.values()],
          verifications: detail.verifications,
          review: null,
          unresolvedRisks: [stopCheck.reason || "Stop condition reached."],
          sqlOverride: sql,
        });
      }
      return getLoopRunDetail(opts.userId, detail.run.id, sql);
    }

    phase = await setLoopPhase({
      runId: detail.run.id,
      projectId: detail.run.projectId,
      from: phase,
      to: "SCHEDULING",
      summary: "Selecting non-conflicting runnable tasks.",
      sqlOverride: sql,
      onEvent: opts.onEvent,
    });

    const { runnable, haltedReason } = scheduleReadyTasks(
      tasks,
      {
        maxTotalIterations: budget.maxIterations,
        usedIterations: counters.usedIterations,
        maxTotalTokens: budget.maxTokens,
        usedTokens: counters.usedTokens,
        maxEstimatedCostUsd: 2,
        estimatedCostUsd: detail.run.estimatedCostUsd,
        maxDurationMs: budget.maxExecutionMs,
        startedAt: counters.startedAtMs,
      },
      budget.maxParallelAgents,
    );

    if (haltedReason || runnable.length === 0) {
      if (haltedReason) {
        phase = await setLoopPhase({
          runId: detail.run.id,
          projectId: detail.run.projectId,
          from: phase,
          to: "PAUSED",
          summary: haltedReason,
          stopReason: haltedReason,
          sqlOverride: sql,
          onEvent: opts.onEvent,
        });
        return getLoopRunDetail(opts.userId, detail.run.id, sql);
      }
      break;
    }

    phase = await setLoopPhase({
      runId: detail.run.id,
      projectId: detail.run.projectId,
      from: phase,
      to: "EXECUTING",
      summary: `Executing ${runnable.length} task(s): ${runnable.map((t) => `@${t.assignedAgent}`).join(", ")}.`,
      sqlOverride: sql,
      onEvent: opts.onEvent,
    });

    let approvalTriggered = false;
    await Promise.all(
      runnable.map(async (node) => {
        const task = tasks.find((t) => t.id === node.id)!;
        const agent = findSpecializedAgent(task.assignedAgent);
        task.status = "running";
        task.iterationCount += 1;
        counters.usedIterations += 1;
        await updateTaskState(task.id, { status: "running", iterationCount: task.iterationCount }, sql);
        opts.onEvent?.({
          type: "loop.task_started",
          runId: detail.run.id,
          phase,
          detail: `${agent.name}: ${task.title}`,
        });

        const isCodingTask =
          task.writePaths.length > 0 ||
          ["frontend", "backend", "database", "ui-ux", "debugger"].includes(task.assignedAgent);

        const upstream = task.dependsOn
          .map((depId) => {
            const dep = tasks.find((x) => x.id === depId);
            return dep?.resultSummary ? `[Upstream @${dep.assignedAgent}: ${dep.title}]\n${dep.resultSummary}` : "";
          })
          .filter(Boolean)
          .join("\n\n");

        const sysPrompt = [
          agent.systemPrompt,
          "Use <tool_call>{\"name\":\"...\",\"args\":{...}}</tool_call> for repository ACI tools (`list_directory`, `search_text`, `inspect_file`, `create_file`, `apply_patch`, `replace_range`, `delete_file`, `run_typecheck`, `run_tests`, `verify_file_exists`).",
          externalToolLines.length > 0
            ? `Available bound MCP & Plugin SDK tools:\n${externalToolLines.join("\n")}`
            : "",
          isCodingTask && detail.run.authorityLevel >= 2
            ? 'Alternatively return JSON {"summary":"...","files":[{"path":"relative/file.ext","content":"full file content"}]} to write files to disk.'
            : "Inspect the repository and provide concrete, verified technical output.",
        ]
          .filter(Boolean)
          .join("\n\n");

        const startedAt = Date.now();
        const completion = await executeGatewayCompletion({
          messages: [
            { role: "system", content: sysPrompt },
            {
              role: "user",
              content: [
                `Objective: ${detail.run.userInstruction}`,
                `Task: ${task.title}`,
                `Description: ${task.description}`,
                task.writePaths.length ? `Target Paths: ${task.writePaths.join(", ")}` : "",
                detail.context?.summaryMarkdown ? `Context Snapshot:\n${detail.context.summaryMarkdown.slice(0, 8000)}` : "",
                upstream ? `Upstream Results:\n${upstream}` : "",
              ]
                .filter(Boolean)
                .join("\n\n"),
            },
          ],
          mode: routingMode,
          taskModelId: task.modelId,
          roleId: task.assignedAgent,
          preferredModelId: opts.preferredModelId || agent.preferredModelId,
          fallbackPolicy: opts.fallbackPolicy,
          userSettings: opts.userSettings,
          userId: opts.userId,
          taskComplexity: task.assignedAgent === "architect" || task.assignedAgent === "security" ? "high" : "medium",
          keys: opts.keys,
          maxTokens: isCodingTask ? 4800 : 2400,
          temperature: 0.2,
          fetchImpl: opts.fetchImpl,
        });

        counters.usedTokens += completion.promptTokens + completion.completionTokens;
        if (completion.ok) {
          await recordAgentModelUsage(
            {
              userId: opts.userId,
              projectId: detail.run.projectId,
              runId: detail.run.id,
              provider: completion.provider,
              modelId: completion.model,
              promptTokens: completion.promptTokens,
              completionTokens: completion.completionTokens,
              estimatedCostUsd: completion.estimatedCostUsd,
              latencyMs: Date.now() - startedAt,
            },
            sql,
          );
        } else {
          task.status = "failed";
          task.verificationStage = "failed";
          task.error = redactSecrets(completion.error || "Agent completion failed.");
          await updateTaskState(task.id, { status: "failed", verificationStage: "failed", error: task.error }, sql);
          const fp = buildFailureFingerprint(task.error);
          counters.repeatedIdenticalFailures = fp === counters.lastFailureFingerprint ? counters.repeatedIdenticalFailures + 1 : 1;
          counters.lastFailureFingerprint = fp;
          return;
        }

        const toolCalls = extractTaskToolCalls(completion.text);
        const taskWrittenPaths: string[] = [];

        try {
          for (const tc of toolCalls) {
            counters.usedToolCalls += 1;
            const res = await executeAciTool({
              runId: detail.run.id,
              taskId: task.id,
              projectId: detail.run.projectId,
              userId: opts.userId,
              agentId: task.assignedAgent,
              workspaceRoot: opts.workspaceRoot,
              toolName: tc.name,
              args: tc.args,
              maxAuthorityLevel: detail.run.authorityLevel,
              approvedActions: approvedMap,
              mcpServerIds: opts.mcpServerIds,
              sqlOverride: sql,
              fetchImpl: opts.fetchImpl,
            });
            opts.onEvent?.({ type: "loop.observation", runId: detail.run.id, phase, detail: res.summary });
            if (res.changedPath) {
              changedFilesMap.set(res.changedPath, { path: res.changedPath, op: res.changeOp ?? "write" });
              taskWrittenPaths.push(res.changedPath);
            }
          }

          // JSON `{ files: [...] }` fallback executed strictly through audited ACI `create_file`
          if (toolCalls.length === 0 && isCodingTask) {
            const parsed = parsePlanJson(completion.text);
            if (Array.isArray(parsed?.files)) {
              for (const item of parsed.files.slice(0, 10)) {
                if (!item || typeof item !== "object") continue;
                const f = item as { path?: unknown; content?: unknown };
                if (typeof f.path !== "string" || typeof f.content !== "string") continue;
                counters.usedToolCalls += 1;
                const res = await executeAciTool({
                  runId: detail.run.id,
                  taskId: task.id,
                  projectId: detail.run.projectId,
                  userId: opts.userId,
                  agentId: task.assignedAgent,
                  workspaceRoot: opts.workspaceRoot,
                  toolName: "create_file",
                  args: { path: f.path, content: f.content },
                  maxAuthorityLevel: detail.run.authorityLevel,
                  approvedActions: approvedMap,
                  sqlOverride: sql,
                });
                opts.onEvent?.({ type: "loop.observation", runId: detail.run.id, phase, detail: res.summary });
                if (res.changedPath) {
                  changedFilesMap.set(res.changedPath, { path: res.changedPath, op: "create" });
                  taskWrittenPaths.push(res.changedPath);
                }
              }
            }
          }
        } catch (err) {
          if (err instanceof AciApprovalRequiredError) {
            approvalTriggered = true;
            const appId = err.approvalId || `apr_${randomUUID()}`;
            await sql.query(
              `insert into ide_loop_approvals
                 (id, run_id, task_id, project_id, owner_id, authority_level, action_type, target, artifact_hash, reason, status)
               values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'pending')`,
              [
                appId,
                detail.run.id,
                task.id,
                detail.run.projectId,
                opts.userId,
                err.authorityLevel,
                err.actionType,
                err.target,
                err.artifactHash,
                err.message,
              ],
            );
            if (!err.approvalId) {
              await createApprovalRequest(
                {
                  userId: opts.userId,
                  projectId: detail.run.projectId,
                  source: "loop_engine",
                  runId: detail.run.id,
                  actionType: err.actionType,
                  authorityLevel: err.authorityLevel,
                  target: err.target,
                  payloadPreview: err.message,
                  artifactHash: err.artifactHash,
                },
                sql,
              ).catch(() => null);
            }
            task.status = "awaiting_approval";
            task.verificationStage = "blocked";
            task.error = err.message;
            await updateTaskState(task.id, { status: "awaiting_approval", verificationStage: "blocked", error: err.message }, sql);
            opts.onEvent?.({
              type: "loop.approval_required",
              runId: detail.run.id,
              phase: "WAITING_FOR_APPROVAL",
              detail: err.message,
              detailPayload: { approvalId: appId, target: err.target, authorityLevel: err.authorityLevel },
            });
            return;
          }
          task.status = "failed";
          task.verificationStage = "failed";
          task.error = redactSecrets(err instanceof Error ? err.message : "Task ACI failure");
          await updateTaskState(task.id, { status: "failed", verificationStage: "failed", error: task.error }, sql);
          return;
        }

        if (isCodingTask && detail.run.authorityLevel >= 2 && taskWrittenPaths.length === 0) {
          counters.zeroDiffTurns += 1;
        } else if (taskWrittenPaths.length > 0) {
          counters.zeroDiffTurns = 0;
        }

        const parsedJson = parsePlanJson(completion.text);
        const summary =
          typeof parsedJson?.summary === "string" && parsedJson.summary.trim()
            ? redactSecrets(parsedJson.summary.trim())
            : redactSecrets(completion.text.trim().slice(0, 1200));

        task.status = "completed";
        task.verificationStage = taskWrittenPaths.length > 0 ? "executed" : "generated";
        task.resultSummary = summary;
        await updateTaskState(
          task.id,
          { status: "completed", verificationStage: task.verificationStage, resultSummary: summary },
          sql,
        );
        opts.onEvent?.({
          type: "loop.task_completed",
          runId: detail.run.id,
          phase,
          detail: `${agent.name}: ${task.title}`,
        });
      }),
    );

    await updateRunState(
      detail.run.id,
      { usedIterations: counters.usedIterations, usedTokens: counters.usedTokens },
      sql,
    );

    if (approvalTriggered) {
      phase = await setLoopPhase({
        runId: detail.run.id,
        projectId: detail.run.projectId,
        from: phase,
        to: "WAITING_FOR_APPROVAL",
        summary: "Paused pending explicit human approval for Authority Level 4/5 action.",
        stopReason: "WAITING_FOR_APPROVAL",
        deliveryStatus: "waiting_for_approval",
        sqlOverride: sql,
        onEvent: opts.onEvent,
      });
      await persistDeliveryReport({
        runId: detail.run.id,
        projectId: detail.run.projectId,
        deliveryState: "waiting_for_approval",
        summary: "Loop execution paused at Authority Gate. Approve or deny pending action to continue.",
        changedFiles: [...changedFilesMap.values()],
        verifications: [],
        review: null,
        unresolvedRisks: ["Human approval pending."],
        sqlOverride: sql,
      });
      return getLoopRunDetail(opts.userId, detail.run.id, sql);
    }

    phase = await setLoopPhase({
      runId: detail.run.id,
      projectId: detail.run.projectId,
      from: phase,
      to: "OBSERVING",
      summary: `Observed batch completion (${changedFilesMap.size} modified workspace path(s)).`,
      sqlOverride: sql,
      onEvent: opts.onEvent,
    });
  }

  // Stage 7-9: VERIFY -> DIAGNOSE -> REPAIR
  const changedFiles = [...changedFilesMap.values()];
  const verifyChecks =
    changedFiles.length > 0
      ? contract.defaultVerifiers
      : (contract.defaultVerifiers.filter((v) => v !== "files") as typeof contract.defaultVerifiers);

  let verifyOutcome = await (async () => {
    phase = await setLoopPhase({
      runId: detail.run.id,
      projectId: detail.run.projectId,
      from: phase,
      to: "VERIFYING",
      summary: `Running independent verification checks (${verifyChecks.join(", ") || "none"}).`,
      sqlOverride: sql,
      onEvent: opts.onEvent,
    });
    const out = await runIndependentVerification({
      runId: detail.run.id,
      projectId: detail.run.projectId,
      workspaceRoot: opts.workspaceRoot,
      changedFiles,
      checks: verifyChecks,
      explicitTestCommand: opts.explicitTestCommand,
      sqlOverride: sql,
    });
    opts.onEvent?.({
      type: "loop.verification",
      runId: detail.run.id,
      phase,
      detail: `${out.checks.filter((c) => c.passed).length}/${out.checks.length} verification check(s) passed.`,
    });
    return out;
  })();

  while (!verifyOutcome.allPassed && counters.repairAttempts < budget.maxRepairAttemptsPerTask) {
    counters.repairAttempts += 1;
    phase = await setLoopPhase({
      runId: detail.run.id,
      projectId: detail.run.projectId,
      from: phase,
      to: "DIAGNOSING",
      summary: `Diagnosing ${verifyOutcome.failedChecks.length} failed check(s) (attempt ${counters.repairAttempts}/${budget.maxRepairAttemptsPerTask}).`,
      sqlOverride: sql,
      onEvent: opts.onEvent,
    });

    phase = await setLoopPhase({
      runId: detail.run.id,
      projectId: detail.run.projectId,
      from: phase,
      to: "REPAIRING",
      summary: `Applying targeted repair #${counters.repairAttempts}.`,
      sqlOverride: sql,
      onEvent: opts.onEvent,
    });

    const repairRes = await runTargetedLoopRepair({
      runId: detail.run.id,
      projectId: detail.run.projectId,
      userId: opts.userId,
      workspaceRoot: opts.workspaceRoot,
      failedChecks: verifyOutcome.failedChecks,
      candidatePaths: changedFiles.map((c) => c.path),
      diagnostics: verifyOutcome.projectReport?.diagnostics,
      keys: opts.keys,
      routingMode,
      preferredModelId: opts.preferredModelId,
      fallbackPolicy: opts.fallbackPolicy,
      userSettings: opts.userSettings,
      sqlOverride: sql,
      fetchImpl: opts.fetchImpl,
    });
    counters.usedTokens += repairRes.tokensUsed;
    counters.usedIterations += 1;
    opts.onEvent?.({
      type: "loop.repair",
      runId: detail.run.id,
      phase,
      detail: repairRes.ok
        ? `Repair applied to: ${repairRes.appliedPaths.join(", ")}`
        : `Repair halted: ${repairRes.error || repairRes.diagnosis}`,
    });

    if (!repairRes.ok) break;
    for (const p of repairRes.appliedPaths) {
      changedFilesMap.set(p, { path: p, op: "edit" });
    }

    phase = await setLoopPhase({
      runId: detail.run.id,
      projectId: detail.run.projectId,
      from: phase,
      to: "VERIFYING",
      summary: "Re-running independent verification after targeted repair.",
      sqlOverride: sql,
      onEvent: opts.onEvent,
    });
    verifyOutcome = await runIndependentVerification({
      runId: detail.run.id,
      projectId: detail.run.projectId,
      workspaceRoot: opts.workspaceRoot,
      changedFiles: [...changedFilesMap.values()],
      checks: verifyChecks,
      explicitTestCommand: opts.explicitTestCommand,
      sqlOverride: sql,
    });
  }

  // Stage 10: REVIEWING
  phase = await setLoopPhase({
    runId: detail.run.id,
    projectId: detail.run.projectId,
    from: phase,
    to: "REVIEWING",
    summary: "Independent Reviewer evaluating diff scope, verification evidence, and security posture.",
    sqlOverride: sql,
    onEvent: opts.onEvent,
  });

  const allVerificationsNow = (await getLoopRunDetail(opts.userId, detail.run.id, sql)).verifications;
  const reviewRes = await runIndependentLoopReview({
    runId: detail.run.id,
    projectId: detail.run.projectId,
    objective: detail.run.userInstruction,
    changedFiles: [...changedFilesMap.values()],
    verifications: allVerificationsNow,
    keys: opts.keys,
    routingMode,
    preferredModelId: opts.preferredModelId,
    fallbackPolicy: opts.fallbackPolicy,
    userSettings: opts.userSettings,
    sqlOverride: sql,
    fetchImpl: opts.fetchImpl,
  });
  counters.usedTokens += reviewRes.tokensUsed;
  opts.onEvent?.({
    type: "loop.review",
    runId: detail.run.id,
    phase,
    detail: `Reviewer verdict: ${reviewRes.review.verdict.toUpperCase()} — ${reviewRes.review.summary}`,
  });

  // Stage 11: DELIVER
  const anyTaskFailed = tasks.some((t) => t.status === "failed");
  const finalChanged = [...changedFilesMap.values()];
  let finalPhase: LoopPhase = "COMPLETED";
  let deliveryState: LoopDeliveryState = "completed_verified";

  if (!verifyOutcome.allPassed || anyTaskFailed || reviewRes.review.verdict === "rejected") {
    finalPhase = "FAILED";
    deliveryState = "failed";
  } else if (reviewRes.review.verdict === "changes_requested") {
    finalPhase = "COMPLETED_WITH_WARNINGS";
    deliveryState = "completed_with_warnings";
  }

  // Mark completed tasks cleanly verified when independent checks passed
  if (finalPhase === "COMPLETED") {
    for (const t of tasks) {
      if (t.status === "completed") {
        await updateTaskState(t.id, { status: "verified", verificationStage: "verified" }, sql);
      }
    }
  }

  await updateRunState(detail.run.id, { usedIterations: counters.usedIterations, usedTokens: counters.usedTokens }, sql);

  const deliverySummary =
    finalPhase === "COMPLETED"
      ? `Verified completion: ${finalChanged.length} file(s) changed on disk, ${verifyOutcome.checks.length} verification check(s) passed, review approved.`
      : `Delivery finished with state ${finalPhase}: ${verifyOutcome.failedChecks.map((f) => f.commandOrCheck).join(", ") || reviewRes.review.summary}`;

  await setLoopPhase({
    runId: detail.run.id,
    projectId: detail.run.projectId,
    from: phase,
    to: finalPhase,
    summary: deliverySummary,
    deliveryStatus: deliveryState,
    sqlOverride: sql,
    onEvent: opts.onEvent,
  });

  const delivery = await persistDeliveryReport({
    runId: detail.run.id,
    projectId: detail.run.projectId,
    deliveryState,
    summary: deliverySummary,
    changedFiles: finalChanged,
    verifications: allVerificationsNow,
    review: reviewRes.review,
    unresolvedRisks: reviewRes.review.findings,
    sqlOverride: sql,
  });

  opts.onEvent?.({
    type: "loop.delivery",
    runId: detail.run.id,
    phase: finalPhase,
    detail: delivery.summary,
  });

  return getLoopRunDetail(opts.userId, detail.run.id, sql);
}

export async function decideLoopApproval(opts: {
  userId: string;
  runId: string;
  approvalId: string;
  approve: boolean;
  workspaceRoot: string;
  keys: GatewayKeys;
  preferredModelId?: string;
  sqlOverride?: SqlClient;
  fetchImpl?: typeof fetch;
}): Promise<LoopRunDetail> {
  const sql = await resolveSql(opts.sqlOverride);
  const detail = await getLoopRunDetail(opts.userId, opts.runId, sql);
  const approval = detail.approvals.find((a) => a.id === opts.approvalId);
  if (!approval) throw new ProjectNotFoundError("Approval request not found in run.");

  if (approval.status !== "pending") {
    throw new Error(`Approval request is already ${approval.status}.`);
  }

  const liveHash = currentTargetHash(opts.workspaceRoot, approval.target);
  if (opts.approve && liveHash !== approval.artifactHash) {
    await sql.query(`update ide_loop_approvals set status = 'stale', decided_at = now() where id = $1`, [approval.id]);
    await appendExecutionEvent(
      {
        runId: detail.run.id,
        taskId: approval.taskId,
        projectId: detail.run.projectId,
        agentId: "supervisor",
        eventType: "loop.approval_stale",
        summary: `Approval invalidated automatically: target "${approval.target}" hash changed since request.`,
      },
      sql,
    );
    return getLoopRunDetail(opts.userId, detail.run.id, sql);
  }

  const nextAppStatus = opts.approve ? "approved" : "denied";
  await sql.query(`update ide_loop_approvals set status = $1, decided_at = now() where id = $2`, [
    nextAppStatus,
    approval.id,
  ]);
  await sql
    .query(
      `update ide_approval_requests
          set status = $1, decided_at = now()
        where user_id = $2 and run_id = $3 and artifact_hash = $4 and status = 'pending'`,
      [nextAppStatus, opts.userId, detail.run.id, approval.artifactHash],
    )
    .catch(() => null);

  if (!opts.approve) {
    if (approval.taskId) {
      await updateTaskState(approval.taskId, { status: "cancelled", verificationStage: "blocked", error: "Denied by user." }, sql);
    }
    await setLoopPhase({
      runId: detail.run.id,
      projectId: detail.run.projectId,
      from: detail.run.loopPhase,
      to: "BLOCKED",
      summary: `Human denied Authority Level ${approval.authorityLevel} action on ${approval.target}.`,
      stopReason: "APPROVAL_DENIED",
      deliveryStatus: "blocked",
      sqlOverride: sql,
    });
    return getLoopRunDetail(opts.userId, detail.run.id, sql);
  }

  if (approval.taskId) {
    await updateTaskState(approval.taskId, { status: "ready", error: null }, sql);
  }
  await setLoopPhase({
    runId: detail.run.id,
    projectId: detail.run.projectId,
    from: detail.run.loopPhase,
    to: "READY",
    summary: `Approved ${approval.actionType} on ${approval.target} (hash ${approval.artifactHash.slice(0, 10)}).`,
    sqlOverride: sql,
  });

  return executeLoopRunLifecycle({
    runId: detail.run.id,
    userId: opts.userId,
    workspaceRoot: opts.workspaceRoot,
    keys: opts.keys,
    preferredModelId: opts.preferredModelId,
    sqlOverride: sql,
    fetchImpl: opts.fetchImpl,
  });
}

export async function controlLoopRun(opts: {
  userId: string;
  runId: string;
  action: "pause" | "cancel" | "resume" | "retry_task";
  taskId?: string;
  workspaceRoot: string;
  keys: GatewayKeys;
  preferredModelId?: string;
  sqlOverride?: SqlClient;
  fetchImpl?: typeof fetch;
}): Promise<LoopRunDetail> {
  const sql = await resolveSql(opts.sqlOverride);
  const detail = await getLoopRunDetail(opts.userId, opts.runId, sql);

  if (opts.action === "pause") {
    await setLoopPhase({
      runId: detail.run.id,
      projectId: detail.run.projectId,
      from: detail.run.loopPhase,
      to: "PAUSED",
      summary: "Run paused by operator.",
      stopReason: "PAUSED_BY_USER",
      sqlOverride: sql,
    });
    return getLoopRunDetail(opts.userId, detail.run.id, sql);
  }

  if (opts.action === "cancel") {
    await setLoopPhase({
      runId: detail.run.id,
      projectId: detail.run.projectId,
      from: detail.run.loopPhase,
      to: "CANCELLED",
      summary: "Run cancelled by operator.",
      stopReason: "CANCELLED_BY_USER",
      sqlOverride: sql,
    });
    return getLoopRunDetail(opts.userId, detail.run.id, sql);
  }

  if (opts.action === "retry_task" && opts.taskId) {
    const t = detail.tasks.find((x) => x.id === opts.taskId);
    if (!t) throw new ProjectNotFoundError("Task not found in run.");
    await updateTaskState(t.id, { status: "ready", verificationStage: "planned", error: null }, sql);
  }

  if (detail.run.loopPhase === "PAUSED") {
    await setLoopPhase({
      runId: detail.run.id,
      projectId: detail.run.projectId,
      from: "PAUSED",
      to: "READY",
      summary: "Resuming paused engineering run.",
      sqlOverride: sql,
    });
  }

  return executeLoopRunLifecycle({
    runId: detail.run.id,
    userId: opts.userId,
    workspaceRoot: opts.workspaceRoot,
    keys: opts.keys,
    preferredModelId: opts.preferredModelId,
    sqlOverride: sql,
    fetchImpl: opts.fetchImpl,
  });
}

export async function recoverInterruptedRuns(opts: {
  userId: string;
  sqlOverride?: SqlClient;
}): Promise<{ recoveredRunIds: string[] }> {
  const sql = await resolveSql(opts.sqlOverride);
  const activePhases: LoopPhase[] = [
    "CONTEXT_BUILDING",
    "PLANNING",
    "PLAN_REVIEW",
    "SCHEDULING",
    "EXECUTING",
    "OBSERVING",
    "VERIFYING",
    "DIAGNOSING",
    "REPAIRING",
    "REVIEWING",
  ];
  const rows = await sql.query<{ id: string; project_id: string; loop_phase: LoopPhase }>(
    `select id, project_id, loop_phase
       from ide_agent_runs
      where owner_id = $1 and loop_phase = any($2::text[])`,
    [opts.userId, activePhases],
  );

  const recoveredRunIds: string[] = [];
  for (const r of rows) {
    // Reconcile any in-flight `running` tasks cleanly back to `ready` without repeating completed/verified tasks.
    const inFlightTasks = await sql.query<{ id: string }>(
      `select id from ide_tasks where run_id = $1 and status = 'running'`,
      [r.id],
    );
    for (const t of inFlightTasks) {
      await updateTaskState(t.id, { status: "ready", error: "Requeued cleanly after runtime interruption." }, sql);
    }
    const obsCountRows = await sql.query<{ cnt: number }>(
      `select count(*)::int as cnt from ide_loop_observations where run_id = $1`,
      [r.id],
    );
    await sql.query(
      `update ide_agent_runs
          set loop_phase = 'PAUSED',
              status = 'paused',
              stop_reason = 'Recovered cleanly after application restart; ready to resume.',
              recovery_checkpoint = $1
        where id = $2`,
      [
        JSON.stringify({
          recoveredAt: new Date().toISOString(),
          previousPhase: r.loop_phase,
          requeuedTasks: inFlightTasks.map((t) => t.id),
          recordedObservations: Number(obsCountRows[0]?.cnt ?? 0),
        }),
        r.id,
      ],
    );
    await appendExecutionEvent(
      {
        runId: r.id,
        projectId: r.project_id,
        agentId: "supervisor",
        eventType: "loop.recovered",
        summary: `Recovered interrupted run safely (requeued ${inFlightTasks.length} unfinished task(s); preserved completed tasks & observations).`,
      },
      sql,
    );
    recoveredRunIds.push(r.id);
  }
  return { recoveredRunIds };
}

export async function getLoopRunDetail(
  userId: string,
  runId: string,
  sqlOverride?: SqlClient,
): Promise<LoopRunDetail> {
  const sql = await resolveSql(sqlOverride);
  const base = await getRunSnapshotForUser(userId, runId, sql);
  const runMetaRows = await sql.query<{
    loop_type: LoopType;
    loop_phase: LoopPhase;
    trigger_source: TriggerSource;
    authority_level: number;
    context_snapshot_id: string | null;
    stop_reason: string | null;
    budget_json: unknown;
    delivery_status: LoopDeliveryState | null;
  }>(
    `select loop_type, loop_phase, trigger_source, authority_level, context_snapshot_id, stop_reason, budget_json, delivery_status
       from ide_agent_runs where id = $1`,
    [runId],
  );
  const meta = runMetaRows[0];
  const loopType: LoopType = meta?.loop_type ?? "feature_development";
  const contract = getLoopContract(loopType);
  const budgetObj = parseJsonObj(meta?.budget_json);
  const budget: LoopBudgetConfig = { ...DEFAULT_CONSERVATIVE_BUDGETS, ...contract.defaultBudgets, ...budgetObj };

  const ctxRows = await sql.query<{
    id: string;
    run_id: string;
    project_id: string;
    owner_id: string;
    workspace_root_hash: string;
    framework: string;
    git_branch: string;
    git_dirty: boolean;
    tech_stack: unknown;
    file_hashes: unknown;
    summary_markdown: string;
    stale: boolean;
    created_at: unknown;
  }>(`select * from ide_loop_contexts where run_id = $1 order by created_at desc limit 1`, [runId]);

  const obsRows = await sql.query<{
    id: number;
    run_id: string;
    task_id: string | null;
    project_id: string;
    agent_id: string;
    tool_name: string;
    authority_level: number;
    input_summary: string;
    output_summary: string;
    ok: boolean;
    exit_code: number | null;
    file_hashes_after: unknown;
    duration_ms: number;
    created_at: unknown;
  }>(`select * from ide_loop_observations where run_id = $1 order by id asc`, [runId]);

  const verRows = await sql.query<{
    id: string;
    run_id: string;
    task_id: string | null;
    project_id: string;
    verifier_tool: string;
    command_or_check: string;
    input_snapshot_hash: string;
    passed: boolean;
    exit_code: number | null;
    stale: boolean;
    evidence_summary: string;
    details: unknown;
    created_at: unknown;
  }>(`select * from ide_loop_verifications where run_id = $1 order by created_at asc`, [runId]);

  const appRows = await sql.query<{
    id: string;
    run_id: string;
    task_id: string | null;
    project_id: string;
    owner_id: string;
    authority_level: number;
    action_type: string;
    target: string;
    artifact_hash: string;
    reason: string;
    status: "pending" | "approved" | "denied" | "stale";
    decided_at: unknown;
    created_at: unknown;
  }>(`select * from ide_loop_approvals where run_id = $1 order by created_at asc`, [runId]);

  const revRows = await sql.query<{
    id: string;
    run_id: string;
    project_id: string;
    reviewer_agent: SpecializedAgentId;
    verdict: "approved" | "changes_requested" | "rejected";
    findings: unknown;
    scope_verified: boolean;
    security_checked: boolean;
    summary: string;
    created_at: unknown;
  }>(`select * from ide_loop_reviews where run_id = $1 order by created_at desc limit 1`, [runId]);

  const delRows = await sql.query<{
    id: string;
    run_id: string;
    project_id: string;
    delivery_state: LoopDeliveryState;
    summary: string;
    changed_files: unknown;
    verification_summary: unknown;
    review_summary: unknown;
    unresolved_risks: unknown;
    created_at: unknown;
  }>(`select * from ide_loop_deliveries where run_id = $1 order by created_at desc limit 1`, [runId]);

  const c = ctxRows[0];
  const rev = revRows[0];
  const del = delRows[0];

  return {
    run: {
      ...base.run,
      loopType,
      loopPhase: meta?.loop_phase ?? "CREATED",
      triggerSource: meta?.trigger_source ?? "user_objective",
      authorityLevel: (Number(meta?.authority_level) || contract.maxAuthorityLevel) as AuthorityLevel,
      contextSnapshotId: meta?.context_snapshot_id ?? null,
      stopReason: meta?.stop_reason ?? null,
      deliveryStatus: meta?.delivery_status ?? null,
      budget,
    },
    contract,
    context: c
      ? {
          id: c.id,
          runId: c.run_id,
          projectId: c.project_id,
          ownerId: c.owner_id,
          workspaceRootHash: c.workspace_root_hash,
          framework: c.framework,
          gitBranch: c.git_branch,
          gitDirty: Boolean(c.git_dirty),
          techStack: parseJsonArr(c.tech_stack).filter((x): x is string => typeof x === "string"),
          fileHashes: parseJsonObj(c.file_hashes) as Record<string, string>,
          summaryMarkdown: c.summary_markdown,
          stale: Boolean(c.stale),
          createdAt: iso(c.created_at),
        }
      : null,
    tasks: base.tasks,
    dependencies: base.dependencies,
    events: base.events,
    observations: obsRows.map((o) => ({
      id: Number(o.id),
      runId: o.run_id,
      taskId: o.task_id,
      projectId: o.project_id,
      agentId: o.agent_id,
      toolName: o.tool_name,
      authorityLevel: Number(o.authority_level) as AuthorityLevel,
      inputSummary: o.input_summary,
      outputSummary: o.output_summary,
      ok: Boolean(o.ok),
      exitCode: o.exit_code === null ? null : Number(o.exit_code),
      fileHashesAfter: parseJsonObj(o.file_hashes_after) as Record<string, string>,
      durationMs: Number(o.duration_ms),
      createdAt: iso(o.created_at),
    })),
    verifications: verRows.map((v) => ({
      id: v.id,
      runId: v.run_id,
      taskId: v.task_id,
      projectId: v.project_id,
      verifierTool: v.verifier_tool,
      commandOrCheck: v.command_or_check,
      inputSnapshotHash: v.input_snapshot_hash,
      passed: Boolean(v.passed),
      exitCode: v.exit_code === null ? null : Number(v.exit_code),
      stale: Boolean(v.stale),
      evidenceSummary: v.evidence_summary,
      details: parseJsonObj(v.details),
      createdAt: iso(v.created_at),
    })),
    approvals: appRows.map((a) => ({
      id: a.id,
      runId: a.run_id,
      taskId: a.task_id,
      projectId: a.project_id,
      ownerId: a.owner_id,
      authorityLevel: Number(a.authority_level) as AuthorityLevel,
      actionType: a.action_type,
      target: a.target,
      artifactHash: a.artifact_hash,
      reason: a.reason,
      status: a.status,
      decidedAt: a.decided_at ? iso(a.decided_at) : null,
      createdAt: iso(a.created_at),
    })),
    unifiedApprovals: await listApprovalRequests(userId, { runId }, sql).catch(() => []),
    review: rev
      ? {
          id: rev.id,
          runId: rev.run_id,
          projectId: rev.project_id,
          reviewerAgent: rev.reviewer_agent,
          verdict: rev.verdict,
          findings: parseJsonArr(rev.findings).filter((x): x is string => typeof x === "string"),
          scopeVerified: Boolean(rev.scope_verified),
          securityChecked: Boolean(rev.security_checked),
          summary: rev.summary,
          createdAt: iso(rev.created_at),
        }
      : null,
    delivery: del
      ? {
          id: del.id,
          runId: del.run_id,
          projectId: del.project_id,
          deliveryState: del.delivery_state,
          summary: del.summary,
          changedFiles: parseJsonArr(del.changed_files) as Array<{ path: string; op: string; sha256?: string | null }>,
          verificationSummary: parseJsonObj(del.verification_summary) as {
            total: number;
            passed: number;
            failed: number;
            stale: number;
          },
          reviewSummary: parseJsonObj(del.review_summary) as { verdict: string; findingsCount: number },
          unresolvedRisks: parseJsonArr(del.unresolved_risks).filter((x): x is string => typeof x === "string"),
          createdAt: iso(del.created_at),
        }
      : null,
    verification: base.verification,
  };
}

export async function listLoopRuns(
  userId: string,
  projectId?: string,
  sqlOverride?: SqlClient,
): Promise<LoopRunExtended[]> {
  const sql = await resolveSql(sqlOverride);
  const rows = projectId
    ? await sql.query<Record<string, unknown>>(
        `select * from ide_agent_runs where owner_id = $1 and project_id = $2 order by started_at desc limit 30`,
        [userId, projectId],
      )
    : await sql.query<Record<string, unknown>>(
        `select * from ide_agent_runs where owner_id = $1 order by started_at desc limit 30`,
        [userId],
      );

  return rows.map((r) => {
    const loopType = (String(r.loop_type || "feature_development") as LoopType);
    const contract = getLoopContract(loopType);
    return {
      id: String(r.id),
      projectId: String(r.project_id),
      ownerId: String(r.owner_id),
      userInstruction: String(r.user_instruction),
      status: r.status as AgentRunRecord["status"],
      routingMode: String(r.routing_mode || "smart"),
      maxIterations: Number(r.max_iterations) || contract.defaultBudgets.maxIterations,
      usedIterations: Number(r.used_iterations) || 0,
      maxTokens: Number(r.max_tokens) || contract.defaultBudgets.maxTokens,
      usedTokens: Number(r.used_tokens) || 0,
      estimatedCostUsd: Number(r.estimated_cost_usd) || 0,
      errorMessage: r.error_message ? String(r.error_message) : null,
      startedAt: iso(r.started_at),
      completedAt: r.completed_at ? iso(r.completed_at) : null,
      loopType,
      loopPhase: String(r.loop_phase || "CREATED") as LoopPhase,
      triggerSource: String(r.trigger_source || "user_objective") as TriggerSource,
      authorityLevel: (Number(r.authority_level) || contract.maxAuthorityLevel) as AuthorityLevel,
      contextSnapshotId: r.context_snapshot_id ? String(r.context_snapshot_id) : null,
      stopReason: r.stop_reason ? String(r.stop_reason) : null,
      deliveryStatus: r.delivery_status ? (String(r.delivery_status) as LoopDeliveryState) : null,
      budget: { ...DEFAULT_CONSERVATIVE_BUDGETS, ...contract.defaultBudgets, ...parseJsonObj(r.budget_json) },
    };
  });
}

export async function computeLoopQualityMetrics(
  userId: string,
  projectId?: string,
  sqlOverride?: SqlClient,
): Promise<LoopQualityMetrics> {
  const sql = await resolveSql(sqlOverride);
  const runs = await listLoopRuns(userId, projectId, sql);
  const totalRuns = runs.length;
  const completedVerifiedRuns = runs.filter((r) => r.loopPhase === "COMPLETED").length;
  const completedWithWarningsRuns = runs.filter((r) => r.loopPhase === "COMPLETED_WITH_WARNINGS").length;
  const blockedRuns = runs.filter((r) => r.loopPhase === "BLOCKED").length;
  const failedRuns = runs.filter((r) => r.loopPhase === "FAILED").length;
  const totalTokensUsed = runs.reduce((acc, r) => acc + r.usedTokens, 0);

  const obsRows = await sql.query<{ total: number; failed: number }>(
    `select count(*)::int as total,
            sum(case when ok = false then 1 else 0 end)::int as failed
       from ide_loop_observations o
       inner join ide_agent_runs r on r.id = o.run_id
      where r.owner_id = $1`,
    [userId],
  );
  const verRows = await sql.query<{ total: number; stale: number; passed: number }>(
    `select count(*)::int as total,
            sum(case when stale = true then 1 else 0 end)::int as stale,
            sum(case when passed = true and stale = false then 1 else 0 end)::int as passed
       from ide_loop_verifications v
       inner join ide_agent_runs r on r.id = v.run_id
      where r.owner_id = $1`,
    [userId],
  );
  const repairRows = await sql.query<{ runs_with_repair: number }>(
    `select count(distinct e.run_id)::int as runs_with_repair
       from ide_execution_events e
       inner join ide_agent_runs r on r.id = e.run_id
      where r.owner_id = $1 and e.event_type = 'loop.repairing'`,
    [userId],
  );

  const totalObservations = Number(obsRows[0]?.total ?? 0);
  const failedObservations = Number(obsRows[0]?.failed ?? 0);
  const totalVer = Number(verRows[0]?.total ?? 0);
  const staleVer = Number(verRows[0]?.stale ?? 0);
  const repairedCount = Number(repairRows[0]?.runs_with_repair ?? 0);

  return {
    totalRuns,
    completedVerifiedRuns,
    completedWithWarningsRuns,
    blockedRuns,
    failedRuns,
    verifiedCompletionRate: totalRuns > 0 ? Number((completedVerifiedRuns / totalRuns).toFixed(3)) : 0,
    firstPassVerificationRate: totalRuns > 0 ? Number((Math.max(0, completedVerifiedRuns - repairedCount) / totalRuns).toFixed(3)) : 0,
    repairSuccessRate: repairedCount > 0 ? Number((Math.min(repairedCount, completedVerifiedRuns) / repairedCount).toFixed(3)) : 0,
    totalObservations,
    failedToolCallRate: totalObservations > 0 ? Number((failedObservations / totalObservations).toFixed(3)) : 0,
    staleVerificationRate: totalVer > 0 ? Number((staleVer / totalVer).toFixed(3)) : 0,
    totalTokensUsed,
  };
}
