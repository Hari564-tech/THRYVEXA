import {
  TERMINAL_LOOP_PHASES,
  type LoopBudgetConfig,
  type LoopBudgetCounters,
  type LoopPhase,
} from "./types.ts";

export class InvalidLoopTransitionError extends Error {
  readonly from: LoopPhase;
  readonly to: LoopPhase;

  constructor(from: LoopPhase, to: LoopPhase) {
    super(`Illegal Loop Engine transition: ${from} -> ${to}`);
    this.name = "InvalidLoopTransitionError";
    this.from = from;
    this.to = to;
  }
}

export const LEGAL_PHASE_TRANSITIONS: Record<LoopPhase, readonly LoopPhase[]> = {
  CREATED: ["CONTEXT_BUILDING", "BLOCKED", "FAILED", "CANCELLED"],
  CONTEXT_BUILDING: ["PLANNING", "BLOCKED", "FAILED", "CANCELLED"],
  PLANNING: ["PLAN_REVIEW", "READY", "BLOCKED", "FAILED", "CANCELLED"],
  PLAN_REVIEW: ["READY", "WAITING_FOR_APPROVAL", "PAUSED", "BLOCKED", "CANCELLED"],
  READY: ["SCHEDULING", "PAUSED", "CANCELLED", "FAILED"],
  SCHEDULING: ["EXECUTING", "WAITING_FOR_APPROVAL", "VERIFYING", "PAUSED", "COMPLETED_WITH_WARNINGS", "FAILED", "CANCELLED"],
  EXECUTING: ["OBSERVING", "WAITING_FOR_APPROVAL", "PAUSED", "FAILED", "CANCELLED"],
  OBSERVING: ["SCHEDULING", "VERIFYING", "DIAGNOSING", "FAILED", "CANCELLED"],
  VERIFYING: ["REVIEWING", "DIAGNOSING", "COMPLETED", "COMPLETED_WITH_WARNINGS", "FAILED", "CANCELLED"],
  DIAGNOSING: ["REPAIRING", "BLOCKED", "FAILED", "PAUSED", "CANCELLED"],
  REPAIRING: ["OBSERVING", "VERIFYING", "FAILED", "PAUSED", "CANCELLED"],
  REVIEWING: ["COMPLETED", "COMPLETED_WITH_WARNINGS", "DIAGNOSING", "BLOCKED", "FAILED", "CANCELLED"],
  WAITING_FOR_APPROVAL: ["READY", "SCHEDULING", "EXECUTING", "BLOCKED", "CANCELLED", "FAILED"],
  PAUSED: ["READY", "SCHEDULING", "CANCELLED", "FAILED"],
  COMPLETED: [],
  COMPLETED_WITH_WARNINGS: [],
  BLOCKED: [],
  FAILED: [],
  CANCELLED: [],
};

export function canTransitionPhase(from: LoopPhase, to: LoopPhase): boolean {
  if (from === to) return true;
  if (TERMINAL_LOOP_PHASES.has(from)) return false;
  return LEGAL_PHASE_TRANSITIONS[from].includes(to);
}

export function assertTransitionPhase(from: LoopPhase, to: LoopPhase): LoopPhase {
  if (!canTransitionPhase(from, to)) {
    throw new InvalidLoopTransitionError(from, to);
  }
  return to;
}

export function evaluateStopConditions(
  budget: LoopBudgetConfig,
  counters: LoopBudgetCounters,
  nowMs = Date.now(),
): { stop: boolean; targetPhase?: "PAUSED" | "FAILED" | "BLOCKED"; reason?: string } {
  if (counters.usedIterations >= budget.maxIterations) {
    return {
      stop: true,
      targetPhase: "PAUSED",
      reason: `Iteration budget reached (${counters.usedIterations}/${budget.maxIterations}). Approve to continue.`,
    };
  }
  if (counters.usedTokens >= budget.maxTokens) {
    return {
      stop: true,
      targetPhase: "PAUSED",
      reason: `Model token budget reached (${counters.usedTokens}/${budget.maxTokens}).`,
    };
  }
  if (counters.usedToolCalls >= budget.maxToolCalls) {
    return {
      stop: true,
      targetPhase: "PAUSED",
      reason: `Tool-call budget reached (${counters.usedToolCalls}/${budget.maxToolCalls}).`,
    };
  }
  if (counters.startedAtMs > 0 && nowMs - counters.startedAtMs >= budget.maxExecutionMs) {
    return {
      stop: true,
      targetPhase: "PAUSED",
      reason: `Execution wall-clock budget reached (${budget.maxExecutionMs}ms).`,
    };
  }
  if (counters.repeatedIdenticalFailures >= budget.maxRepeatedIdenticalFailures) {
    return {
      stop: true,
      targetPhase: "FAILED",
      reason: `Stopped repeated identical failures (${counters.repeatedIdenticalFailures} consecutive matches).`,
    };
  }
  if (counters.zeroDiffTurns >= budget.maxZeroDiffTurns) {
    return {
      stop: true,
      targetPhase: "BLOCKED",
      reason: `Stopped after ${counters.zeroDiffTurns} consecutive coding turns without measurable disk progress.`,
    };
  }
  return { stop: false };
}

/** Legacy coarse ide_agent_runs.status compatible with DB constraint in 0003_nexus_ide.sql */
export function mapLoopPhaseToLegacyStatus(
  phase: LoopPhase,
): "queued" | "planning" | "running" | "paused" | "awaiting_approval" | "completed" | "failed" | "cancelled" {
  switch (phase) {
    case "CREATED":
    case "CONTEXT_BUILDING":
      return "queued";
    case "PLANNING":
    case "PLAN_REVIEW":
    case "READY":
      return "planning";
    case "SCHEDULING":
    case "EXECUTING":
    case "OBSERVING":
    case "VERIFYING":
    case "DIAGNOSING":
    case "REPAIRING":
    case "REVIEWING":
      return "running";
    case "WAITING_FOR_APPROVAL":
      return "awaiting_approval";
    case "PAUSED":
      return "paused";
    case "COMPLETED":
    case "COMPLETED_WITH_WARNINGS":
      return "completed";
    case "BLOCKED":
    case "FAILED":
      return "failed";
    case "CANCELLED":
      return "cancelled";
  }
}

export function buildFailureFingerprint(rawError: string): string {
  return rawError
    .toLowerCase()
    .replace(/\d+/g, "#")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160);
}
