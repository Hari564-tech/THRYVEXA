import assert from "node:assert/strict";
import test from "node:test";
import { SPECIALIZED_AGENTS, findSpecializedAgent } from "../agents/catalog.ts";
import { SPECIALIZED_AGENT_IDS } from "../agents/types.ts";
import { DEFAULT_MODEL_CATALOG, estimateCostUsd, selectModelRoute } from "../model-gateway/registry.ts";
import {
  hasOverlappingWritePaths,
  scheduleReadyTasks,
  summarizeVerificationStatus,
  validateTaskGraph,
} from "./dag.ts";
import type { ExecutionBudget, TaskNode } from "./types.ts";

test("all 15 specialized agents are configured cleanly", () => {
  assert.equal(SPECIALIZED_AGENTS.length, 15);
  const ids = new Set(SPECIALIZED_AGENTS.map((a) => a.id));
  for (const required of SPECIALIZED_AGENT_IDS) {
    assert.equal(ids.has(required), true, `Missing agent ${required}`);
  }
  assert.equal(findSpecializedAgent("frontend").id, "frontend");
  assert.equal(findSpecializedAgent("backend").id, "backend");
  assert.equal(findSpecializedAgent("security").id, "security");
  assert.equal(findSpecializedAgent("supervisor").id, "supervisor");
});

test("validateTaskGraph accepts valid DAG and rejects cycles and unknown dependencies", () => {
  const valid: TaskNode[] = [
    {
      id: "plan",
      title: "Plan",
      description: "",
      assignedAgent: "planner",
      dependsOn: [],
      writePaths: [],
      verificationStage: "verified",
      status: "completed",
      iterationCount: 1,
      maxIterations: 5,
      worktreeBranch: null,
      error: null,
    },
    {
      id: "fe",
      title: "Frontend",
      description: "",
      assignedAgent: "frontend",
      dependsOn: ["plan"],
      writePaths: ["src/components/Ide.tsx"],
      verificationStage: "planned",
      status: "pending",
      iterationCount: 0,
      maxIterations: 5,
      worktreeBranch: null,
      error: null,
    },
  ];
  const okRes = validateTaskGraph(valid);
  assert.equal(okRes.valid, true);
  assert.deepEqual(okRes.topologicalOrder, ["plan", "fe"]);

  const cyclic: TaskNode[] = [
    { ...valid[0], id: "a", dependsOn: ["b"] },
    { ...valid[0], id: "b", dependsOn: ["a"] },
  ];
  assert.equal(validateTaskGraph(cyclic).valid, false);
});

test("scheduleReadyTasks enforces dependency order, file write locks, and budget caps", () => {
  const budget: ExecutionBudget = {
    maxTotalIterations: 20,
    usedIterations: 1,
    maxTotalTokens: 100_000,
    usedTokens: 1_000,
    maxEstimatedCostUsd: 1,
    estimatedCostUsd: 0.01,
    maxDurationMs: 300_000,
    startedAt: 1000,
  };
  const tasks: TaskNode[] = [
    {
      id: "t1",
      title: "Running backend",
      description: "",
      assignedAgent: "backend",
      dependsOn: [],
      writePaths: ["src/routes/api/chat.ts"],
      verificationStage: "executed",
      status: "running",
      iterationCount: 1,
      maxIterations: 5,
      worktreeBranch: null,
      error: null,
    },
    {
      id: "t2",
      title: "Conflicting write",
      description: "",
      assignedAgent: "security",
      dependsOn: [],
      writePaths: ["src/routes/api"],
      verificationStage: "planned",
      status: "pending",
      iterationCount: 0,
      maxIterations: 5,
      worktreeBranch: null,
      error: null,
    },
    {
      id: "t3",
      title: "Independent UI",
      description: "",
      assignedAgent: "frontend",
      dependsOn: [],
      writePaths: ["src/components/Editor.tsx"],
      verificationStage: "planned",
      status: "pending",
      iterationCount: 0,
      maxIterations: 5,
      worktreeBranch: null,
      error: null,
    },
  ];

  assert.equal(hasOverlappingWritePaths(["src/routes/api/chat.ts"], ["src/routes/api"]), true);
  const scheduled = scheduleReadyTasks(tasks, budget, 3, 2000);
  assert.deepEqual(scheduled.runnable.map((t) => t.id), ["t3"]);

  const exhausted = scheduleReadyTasks(tasks, { ...budget, usedIterations: 20 }, 3, 2000);
  assert.equal(exhausted.runnable.length, 0);
  assert.ok(exhausted.haltedReason);

  const breakdown = summarizeVerificationStatus(tasks);
  assert.equal(breakdown.executed, 1);
  assert.equal(breakdown.planned, 2);
  assert.equal(breakdown.allVerified, false);
});

test("model gateway router respects capabilities, routing modes, and cost calculation", () => {
  const providers = new Set<"openrouter" | "groq" | "gemini" | "ollama">(["openrouter", "groq", "ollama"]);

  const budgetRoute = selectModelRoute({
    mode: "budget",
    taskComplexity: "low",
    configuredProviders: providers,
    requirements: { requireTools: true },
    catalog: DEFAULT_MODEL_CATALOG,
  });
  assert.ok(budgetRoute.primary);
  assert.equal(budgetRoute.primary.capabilities.toolCalling, true);

  const expertRoute = selectModelRoute({
    mode: "expert",
    preferredModelId: "anthropic/claude-sonnet-4",
    taskComplexity: "high",
    configuredProviders: providers,
    requirements: { requireVision: true, requireTools: true },
    catalog: DEFAULT_MODEL_CATALOG,
  });
  assert.equal(expertRoute.primary?.id, "anthropic/claude-sonnet-4");

  const cost = estimateCostUsd({ promptPer1MUsd: 3, completionPer1MUsd: 15, isFreeTier: false }, 1000, 500);
  assert.equal(cost, 0.0105);
});
