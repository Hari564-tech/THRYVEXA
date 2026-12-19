import type {
  ExecutionBudget,
  PlanValidationResult,
  TaskNode,
  VerificationBreakdown,
} from "./types.ts";

/**
 * Validates DAG task uniqueness, dependency integrity, and absence of cycles.
 */
export function validateTaskGraph(tasks: readonly TaskNode[]): PlanValidationResult {
  const errors: string[] = [];
  const byId = new Map<string, TaskNode>();

  for (const task of tasks) {
    if (byId.has(task.id)) {
      errors.push(`Duplicate task id: ${task.id}`);
      continue;
    }
    byId.set(task.id, task);
  }

  for (const task of tasks) {
    for (const depId of task.dependsOn) {
      if (depId === task.id) {
        errors.push(`Self dependency detected on task: ${task.id}`);
      } else if (!byId.has(depId)) {
        errors.push(`Task ${task.id} depends on unknown task ${depId}`);
      }
    }
  }

  const state = new Map<string, "unvisited" | "visiting" | "visited">();
  for (const task of tasks) state.set(task.id, "unvisited");
  const order: string[] = [];

  const visit = (id: string): boolean => {
    const cur = state.get(id);
    if (cur === "visiting") {
      errors.push(`Dependency cycle detected involving task ${id}`);
      return false;
    }
    if (cur === "visited") return true;
    state.set(id, "visiting");
    const task = byId.get(id);
    if (task) {
      for (const dep of task.dependsOn) {
        if (byId.has(dep) && !visit(dep)) return false;
      }
    }
    state.set(id, "visited");
    order.push(id);
    return true;
  };

  for (const task of tasks) {
    if (state.get(task.id) === "unvisited") visit(task.id);
  }

  return {
    valid: errors.length === 0,
    errors,
    topologicalOrder: errors.length === 0 ? order : [],
  };
}

/**
 * Returns tasks ordered by validated topological dependency order, preserving all TaskNode fields (including `modelId`).
 */
export function sortTasksTopologically<T extends TaskNode>(tasks: readonly T[]): T[] {
  const check = validateTaskGraph(tasks);
  if (!check.valid) return [...tasks];
  const byId = new Map(tasks.map((t) => [t.id, t]));
  return check.topologicalOrder
    .map((id) => byId.get(id))
    .filter((t): t is T => Boolean(t));
}

function normalizeWritePath(raw: string): string {
  return raw.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "").toLowerCase();
}

/**
 * Checks if two task write path lists could silently overwrite each other
 * (exact match or ancestor directory containment).
 */
export function hasOverlappingWritePaths(pathsA: readonly string[], pathsB: readonly string[]): boolean {
  if (!pathsA.length || !pathsB.length) return false;
  const normA = pathsA.map(normalizeWritePath).filter(Boolean);
  const normB = pathsB.map(normalizeWritePath).filter(Boolean);
  for (const a of normA) {
    for (const b of normB) {
      if (a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`)) {
        return true;
      }
    }
  }
  return false;
}

export function isBudgetExhausted(
  budget: ExecutionBudget,
  now = Date.now(),
): { exhausted: boolean; reason?: string } {
  if (budget.usedIterations >= budget.maxTotalIterations) {
    return { exhausted: true, reason: "Max total orchestration iterations reached." };
  }
  if (budget.usedTokens >= budget.maxTotalTokens) {
    return { exhausted: true, reason: "Max token budget reached." };
  }
  if (budget.estimatedCostUsd >= budget.maxEstimatedCostUsd && budget.maxEstimatedCostUsd > 0) {
    return { exhausted: true, reason: "Max estimated cost budget reached." };
  }
  if (budget.startedAt > 0 && now - budget.startedAt >= budget.maxDurationMs) {
    return { exhausted: true, reason: "Max execution duration elapsed." };
  }
  return { exhausted: false };
}

/**
 * Computes next parallel-safe runnable tasks honoring dependencies, write locks, concurrency, and budgets.
 */
export function scheduleReadyTasks(
  tasks: readonly TaskNode[],
  budget: ExecutionBudget,
  maxConcurrency = 3,
  now = Date.now(),
): { runnable: TaskNode[]; haltedReason?: string } {
  const budgetCheck = isBudgetExhausted(budget, now);
  if (budgetCheck.exhausted) {
    return { runnable: [], haltedReason: budgetCheck.reason };
  }

  const byId = new Map(tasks.map((t) => [t.id, t]));
  const runningTasks = tasks.filter((t) => t.status === "running");
  const availableSlots = Math.max(0, maxConcurrency - runningTasks.length);
  if (availableSlots === 0) return { runnable: [] };

  const activeWritePaths: string[] = runningTasks.flatMap((t) => t.writePaths);
  const chosen: TaskNode[] = [];

  for (const task of tasks) {
    if (chosen.length >= availableSlots) break;
    if (task.status !== "pending" && task.status !== "ready") continue;
    if (task.iterationCount >= task.maxIterations) continue;

    const depsSatisfied = task.dependsOn.every((depId) => {
      const dep = byId.get(depId);
      return dep && (dep.status === "completed" || dep.status === "verified");
    });
    if (!depsSatisfied) continue;

    // Prevent concurrent edits to the same files unless separated onto dedicated worktree branches
    const isolatedBranch = Boolean(task.worktreeBranch);
    if (!isolatedBranch && hasOverlappingWritePaths(activeWritePaths, task.writePaths)) {
      continue;
    }

    chosen.push(task);
    if (!isolatedBranch) {
      activeWritePaths.push(...task.writePaths);
    }
  }

  return { runnable: chosen };
}

export function summarizeVerificationStatus(tasks: readonly TaskNode[]): VerificationBreakdown {
  const counts: VerificationBreakdown = {
    total: tasks.length,
    planned: 0,
    generated: 0,
    executed: 0,
    tested: 0,
    verified: 0,
    failed: 0,
    blocked: 0,
    allVerified: tasks.length > 0,
  };

  for (const task of tasks) {
    counts[task.verificationStage] += 1;
    if (task.verificationStage !== "verified") {
      counts.allVerified = false;
    }
  }

  return counts;
}
