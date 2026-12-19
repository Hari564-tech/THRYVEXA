import { randomUUID } from "node:crypto";
import {
  ProjectForbiddenError,
  ProjectNotFoundError,
  createProjectForUser,
  ensureProjectUserProfile,
  getProjectForUser,
  listProjectsForUser,
  type SqlClient,
} from "../projects/projects.server.ts";
import { AgentIdSchema, type SpecializedAgentId } from "../agents/types.ts";
import { summarizeVerificationStatus } from "./dag.ts";
import type { TaskLifecycleStatus, TaskNode, VerificationBreakdown } from "./types.ts";
import type { VerificationStage } from "../shared/contracts.ts";

export interface AgentRunRecord {
  id: string;
  projectId: string;
  ownerId: string;
  userInstruction: string;
  status:
    | "queued"
    | "planning"
    | "running"
    | "paused"
    | "awaiting_approval"
    | "completed"
    | "failed"
    | "cancelled";
  routingMode: string;
  maxIterations: number;
  usedIterations: number;
  maxTokens: number;
  usedTokens: number;
  estimatedCostUsd: number;
  errorMessage: string | null;
  startedAt: string;
  completedAt: string | null;
}

export interface PersistedTaskRecord extends TaskNode {
  runId: string;
  projectId: string;
  requiresApproval: boolean;
  resultSummary: string | null;
}

export interface ExecutionEventRecord {
  id: number;
  runId: string;
  taskId: string | null;
  projectId: string;
  agentId: string;
  eventType: string;
  summary: string;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface AgentRunSnapshot {
  run: AgentRunRecord;
  tasks: PersistedTaskRecord[];
  dependencies: { taskId: string; dependsOnTaskId: string }[];
  events: ExecutionEventRecord[];
  verification: VerificationBreakdown;
}

function iso(v: unknown): string {
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "string" && v) return v;
  return new Date().toISOString();
}

function parseJsonArray(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.filter((x): x is string => typeof x === "string");
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw) as unknown;
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
    } catch {
      return [];
    }
  }
  return [];
}

function parseJsonObject(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      /* ignore */
    }
  }
  return {};
}

async function resolveSql(sqlOverride?: SqlClient): Promise<SqlClient> {
  if (sqlOverride) return sqlOverride;
  const { getSql } = await import("../../lib/db.ts");
  return getSql();
}

interface RawRunRow {
  id: string;
  project_id: string;
  owner_id: string;
  user_instruction: string;
  status: AgentRunRecord["status"];
  routing_mode: string;
  max_iterations: number;
  used_iterations: number;
  max_tokens: number;
  used_tokens: number;
  estimated_cost_usd: string | number;
  error_message: string | null;
  started_at: unknown;
  completed_at: unknown;
}

function toRunRecord(row: RawRunRow): AgentRunRecord {
  return {
    id: row.id,
    projectId: row.project_id,
    ownerId: row.owner_id,
    userInstruction: row.user_instruction,
    status: row.status,
    routingMode: row.routing_mode,
    maxIterations: Number(row.max_iterations) || 40,
    usedIterations: Number(row.used_iterations) || 0,
    maxTokens: Number(row.max_tokens) || 250_000,
    usedTokens: Number(row.used_tokens) || 0,
    estimatedCostUsd: Number(row.estimated_cost_usd) || 0,
    errorMessage: row.error_message,
    startedAt: iso(row.started_at),
    completedAt: row.completed_at ? iso(row.completed_at) : null,
  };
}

export async function ensureOrchestrationProject(
  user: { id: string; email?: string | null; name?: string | null },
  requestedProjectId?: string | null,
  sqlOverride?: SqlClient,
) {
  const sql = await resolveSql(sqlOverride);
  await ensureProjectUserProfile(sql, user);

  if (requestedProjectId?.trim()) {
    return getProjectForUser(user.id, requestedProjectId.trim(), sql);
  }

  const existing = await listProjectsForUser(user.id, sql);
  if (existing.length > 0) return existing[0];

  return createProjectForUser(
    user,
    {
      name: "NEXUS Active Workspace",
      description: "Default autonomous multi-agent IDE project workspace",
      defaultBranch: "main",
      techStack: ["typescript", "react"],
    },
    sql,
  );
}

export async function createAgentRunRecord(
  input: {
    projectId: string;
    ownerId: string;
    instruction: string;
    routingMode: string;
    maxIterations?: number;
    maxTokens?: number;
  },
  sqlOverride?: SqlClient,
): Promise<AgentRunRecord> {
  const sql = await resolveSql(sqlOverride);
  const id = `run_${randomUUID()}`;
  const rows = await sql.query<RawRunRow>(
    `insert into ide_agent_runs
       (id, project_id, owner_id, user_instruction, status, routing_mode, max_iterations, max_tokens)
     values ($1, $2, $3, $4, 'planning', $5, $6, $7)
     returning *`,
    [
      id,
      input.projectId,
      input.ownerId,
      input.instruction.slice(0, 8000),
      input.routingMode,
      input.maxIterations ?? 40,
      input.maxTokens ?? 250_000,
    ],
  );
  return toRunRecord(rows[0]);
}

export async function updateRunState(
  runId: string,
  patch: Partial<{
    status: AgentRunRecord["status"];
    usedIterations: number;
    usedTokens: number;
    estimatedCostUsd: number;
    errorMessage: string | null;
    completed: boolean;
  }>,
  sqlOverride?: SqlClient,
): Promise<void> {
  const sql = await resolveSql(sqlOverride);
  await sql.query(
    `update ide_agent_runs
     set status = coalesce($2, status),
         used_iterations = coalesce($3, used_iterations),
         used_tokens = coalesce($4, used_tokens),
         estimated_cost_usd = coalesce($5, estimated_cost_usd),
         error_message = case when $6::text is not null then $6 else error_message end,
         completed_at = case when $7::boolean then now() else completed_at end
     where id = $1`,
    [
      runId,
      patch.status ?? null,
      patch.usedIterations ?? null,
      patch.usedTokens ?? null,
      patch.estimatedCostUsd ?? null,
      patch.errorMessage ?? null,
      Boolean(patch.completed),
    ],
  );
}

export async function savePlannedTasks(
  runId: string,
  projectId: string,
  tasks: (TaskNode & { requiresApproval?: boolean })[],
  sqlOverride?: SqlClient,
): Promise<PersistedTaskRecord[]> {
  const sql = await resolveSql(sqlOverride);
  const persisted: PersistedTaskRecord[] = [];

  for (const t of tasks) {
    await sql.query(
      `insert into ide_tasks
         (id, run_id, project_id, title, description, assigned_agent, model_id, write_paths, status, verification_stage, max_iterations)
       values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11)`,
      [
        t.id,
        runId,
        projectId,
        t.title.slice(0, 200),
        t.description.slice(0, 4000),
        t.assignedAgent,
        t.modelId ?? null,
        JSON.stringify(t.writePaths),
        t.status,
        t.verificationStage,
        t.maxIterations,
      ],
    );
    persisted.push({
      ...t,
      modelId: t.modelId ?? null,
      runId,
      projectId,
      requiresApproval: Boolean(t.requiresApproval),
      resultSummary: null,
    });
  }

  for (const t of tasks) {
    for (const dep of t.dependsOn) {
      await sql.query(
        `insert into ide_task_dependencies (task_id, depends_on_task_id)
         values ($1, $2)
         on conflict do nothing`,
        [t.id, dep],
      );
    }
  }

  return persisted;
}

export async function updateTaskState(
  taskId: string,
  patch: Partial<{
    status: TaskLifecycleStatus;
    verificationStage: VerificationStage;
    iterationCount: number;
    modelId: string | null;
    resultSummary: string | null;
    error: string | null;
  }>,
  sqlOverride?: SqlClient,
): Promise<void> {
  const sql = await resolveSql(sqlOverride);
  const hasModelId = Object.prototype.hasOwnProperty.call(patch, "modelId");
  await sql.query(
    `update ide_tasks
     set status = coalesce($2, status),
         verification_stage = coalesce($3, verification_stage),
         iteration_count = coalesce($4, iteration_count),
         result_summary = coalesce($5, result_summary),
         error_message = coalesce($6, error_message),
         model_id = case when $7::boolean then $8 else model_id end,
         updated_at = now()
     where id = $1`,
    [
      taskId,
      patch.status ?? null,
      patch.verificationStage ?? null,
      patch.iterationCount ?? null,
      patch.resultSummary ?? null,
      patch.error ?? null,
      hasModelId,
      patch.modelId ?? null,
    ],
  );
}

export async function appendExecutionEvent(
  event: {
    runId: string;
    taskId?: string | null;
    projectId: string;
    agentId: string;
    eventType: string;
    summary: string;
    payload?: Record<string, unknown>;
  },
  sqlOverride?: SqlClient,
): Promise<ExecutionEventRecord> {
  const sql = await resolveSql(sqlOverride);
  const rows = await sql.query<{
    id: number;
    run_id: string;
    task_id: string | null;
    project_id: string;
    agent_id: string;
    event_type: string;
    summary: string;
    payload: unknown;
    created_at: unknown;
  }>(
    `insert into ide_execution_events
       (run_id, task_id, project_id, agent_id, event_type, summary, payload)
     values ($1, $2, $3, $4, $5, $6, $7::jsonb)
     returning *`,
    [
      event.runId,
      event.taskId ?? null,
      event.projectId,
      event.agentId,
      event.eventType,
      event.summary.slice(0, 1000),
      JSON.stringify(event.payload ?? {}),
    ],
  );
  const r = rows[0];
  return {
    id: Number(r.id),
    runId: r.run_id,
    taskId: r.task_id,
    projectId: r.project_id,
    agentId: r.agent_id,
    eventType: r.event_type,
    summary: r.summary,
    payload: parseJsonObject(r.payload),
    createdAt: iso(r.created_at),
  };
}

export async function recordAgentModelUsage(
  usage: {
    userId: string;
    projectId: string | null;
    runId?: string | null;
    provider: string;
    modelId: string;
    promptTokens: number;
    completionTokens: number;
    estimatedCostUsd: number;
    latencyMs: number;
  },
  sqlOverride?: SqlClient,
): Promise<void> {
  const sql = await resolveSql(sqlOverride);
  await sql.query(
    `insert into ide_model_usage
       (user_id, project_id, run_id, provider, model_id, prompt_tokens, completion_tokens, estimated_cost_usd, latency_ms)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      usage.userId,
      usage.projectId || null,
      usage.runId || null,
      usage.provider,
      usage.modelId,
      Math.max(0, Math.round(usage.promptTokens)),
      Math.max(0, Math.round(usage.completionTokens)),
      usage.estimatedCostUsd,
      Math.max(0, Math.round(usage.latencyMs)),
    ],
  );
}

export async function listRunsForUser(
  userId: string,
  projectId?: string,
  sqlOverride?: SqlClient,
): Promise<AgentRunRecord[]> {
  const sql = await resolveSql(sqlOverride);
  const rows = projectId
    ? await sql.query<RawRunRow>(
        `select * from ide_agent_runs where owner_id = $1 and project_id = $2 order by started_at desc limit 40`,
        [userId, projectId],
      )
    : await sql.query<RawRunRow>(
        `select * from ide_agent_runs where owner_id = $1 order by started_at desc limit 40`,
        [userId],
      );
  return rows.map(toRunRecord);
}

export async function getRunSnapshotForUser(
  userId: string,
  runId: string,
  sqlOverride?: SqlClient,
): Promise<AgentRunSnapshot> {
  const sql = await resolveSql(sqlOverride);
  const runRows = await sql.query<RawRunRow>("select * from ide_agent_runs where id = $1", [runId]);
  const runRow = runRows[0];
  if (!runRow) throw new ProjectNotFoundError("Orchestration run not found.");
  if (runRow.owner_id !== userId) {
    throw new ProjectForbiddenError("Forbidden: you do not own this orchestration run.");
  }

  const taskRows = await sql.query<{
    id: string;
    run_id: string;
    project_id: string;
    title: string;
    description: string;
    assigned_agent: string;
    model_id: string | null;
    write_paths: unknown;
    worktree_branch: string | null;
    status: TaskLifecycleStatus;
    verification_stage: VerificationStage;
    iteration_count: number;
    max_iterations: number;
    result_summary: string | null;
    error_message: string | null;
  }>("select * from ide_tasks where run_id = $1 order by created_at asc", [runId]);

  const depRows = await sql.query<{ task_id: string; depends_on_task_id: string }>(
    `select d.task_id, d.depends_on_task_id
     from ide_task_dependencies d
     inner join ide_tasks t on t.id = d.task_id
     where t.run_id = $1`,
    [runId],
  );

  const depsByTask = new Map<string, string[]>();
  for (const d of depRows) {
    const arr = depsByTask.get(d.task_id) ?? [];
    arr.push(d.depends_on_task_id);
    depsByTask.set(d.task_id, arr);
  }

  const eventRows = await sql.query<{
    id: number;
    run_id: string;
    task_id: string | null;
    project_id: string;
    agent_id: string;
    event_type: string;
    summary: string;
    payload: unknown;
    created_at: unknown;
  }>("select * from ide_execution_events where run_id = $1 order by id asc", [runId]);

  const tasks: PersistedTaskRecord[] = taskRows.map((t) => {
    const parsedAgent = AgentIdSchema.safeParse(t.assigned_agent);
    const agentId: SpecializedAgentId = parsedAgent.success ? parsedAgent.data : "backend";
    return {
      id: t.id,
      runId: t.run_id,
      projectId: t.project_id,
      title: t.title,
      description: t.description,
      assignedAgent: agentId,
      modelId: t.model_id ?? null,
      dependsOn: depsByTask.get(t.id) ?? [],
      writePaths: parseJsonArray(t.write_paths),
      verificationStage: t.verification_stage,
      status: t.status,
      iterationCount: Number(t.iteration_count) || 0,
      maxIterations: Number(t.max_iterations) || 5,
      worktreeBranch: t.worktree_branch,
      error: t.error_message,
      requiresApproval: false,
      resultSummary: t.result_summary,
    };
  });

  const events: ExecutionEventRecord[] = eventRows.map((e) => ({
    id: Number(e.id),
    runId: e.run_id,
    taskId: e.task_id,
    projectId: e.project_id,
    agentId: e.agent_id,
    eventType: e.event_type,
    summary: e.summary,
    payload: parseJsonObject(e.payload),
    createdAt: iso(e.created_at),
  }));

  return {
    run: toRunRecord(runRow),
    tasks,
    dependencies: depRows.map((d) => ({
      taskId: d.task_id,
      dependsOnTaskId: d.depends_on_task_id,
    })),
    events,
    verification: summarizeVerificationStatus(tasks),
  };
}
