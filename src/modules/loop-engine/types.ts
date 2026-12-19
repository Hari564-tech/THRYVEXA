import { z } from "zod";
import type { SpecializedAgentId } from "../agents/types.ts";
import type { AgentsInstructionSet } from "../shared/contracts.ts";

export const LOOP_PHASES = [
  "CREATED",
  "CONTEXT_BUILDING",
  "PLANNING",
  "PLAN_REVIEW",
  "READY",
  "SCHEDULING",
  "EXECUTING",
  "OBSERVING",
  "VERIFYING",
  "DIAGNOSING",
  "REPAIRING",
  "REVIEWING",
  "WAITING_FOR_APPROVAL",
  "PAUSED",
  "COMPLETED",
  "COMPLETED_WITH_WARNINGS",
  "BLOCKED",
  "FAILED",
  "CANCELLED",
] as const;

export const LoopPhaseSchema = z.enum(LOOP_PHASES);
export type LoopPhase = z.infer<typeof LoopPhaseSchema>;

export const TERMINAL_LOOP_PHASES = new Set<LoopPhase>([
  "COMPLETED",
  "COMPLETED_WITH_WARNINGS",
  "BLOCKED",
  "FAILED",
  "CANCELLED",
]);

export const LOOP_TYPES = [
  "project_understanding",
  "feature_development",
  "bug_fix",
  "test_repair",
  "build_repair",
  "ui_engineering",
  "code_review",
  "dependency_migration",
  "security_remediation",
  "release_engineering",
  "continuous_maintenance",
] as const;

export const LoopTypeSchema = z.enum(LOOP_TYPES);
export type LoopType = z.infer<typeof LoopTypeSchema>;

export const TRIGGER_SOURCES = [
  "user_objective",
  "selected_issue",
  "failed_test",
  "build_failure",
  "review_finding",
  "resume_request",
  "scheduled_check",
] as const;

export const TriggerSourceSchema = z.enum(TRIGGER_SOURCES);
export type TriggerSource = z.infer<typeof TriggerSourceSchema>;

/** 1=Read, 2=Workspace Write, 3=Local Execution, 4=External Action, 5=High Impact */
export type AuthorityLevel = 1 | 2 | 3 | 4 | 5;

export const AUTHORITY_LABELS: Record<AuthorityLevel, string> = {
  1: "Level 1 · Read",
  2: "Level 2 · Workspace Write",
  3: "Level 3 · Local Execution",
  4: "Level 4 · External Action",
  5: "Level 5 · High-Impact Gate",
};

export interface LoopBudgetConfig {
  maxIterations: number;
  maxRepairAttemptsPerTask: number;
  maxTaskCount: number;
  maxParallelAgents: number;
  maxExecutionMs: number;
  maxTokens: number;
  maxToolCalls: number;
  maxCommandOutputChars: number;
  maxRepeatedIdenticalFailures: number;
  maxZeroDiffTurns: number;
}

export interface LoopBudgetCounters {
  usedIterations: number;
  usedTokens: number;
  usedToolCalls: number;
  repairAttempts: number;
  repeatedIdenticalFailures: number;
  lastFailureFingerprint: string | null;
  zeroDiffTurns: number;
  startedAtMs: number;
}

export interface LoopContract {
  loopType: LoopType;
  title: string;
  description: string;
  allowedTriggers: TriggerSource[];
  contextProjection: string[];
  maxAuthorityLevel: AuthorityLevel;
  defaultVerifiers: Array<"files" | "typecheck" | "lint" | "test" | "build" | "browser_qa" | "security">;
  stopConditionSummary: string;
  writeBackRule: string;
  defaultBudgets: LoopBudgetConfig;
  requiresExplicitEnable?: boolean;
}

export interface LoopContextSnapshot {
  id: string;
  runId: string;
  projectId: string;
  ownerId: string;
  workspaceRootHash: string;
  framework: string;
  gitBranch: string;
  gitDirty: boolean;
  techStack: string[];
  fileHashes: Record<string, string>;
  summaryMarkdown: string;
  agentsInstructions?: AgentsInstructionSet;
  activeSkillSlugs?: string[];
  stale: boolean;
  createdAt: string;
}

export interface LoopObservationRecord {
  id: number;
  runId: string;
  taskId: string | null;
  projectId: string;
  agentId: string;
  toolName: string;
  authorityLevel: AuthorityLevel;
  inputSummary: string;
  outputSummary: string;
  ok: boolean;
  exitCode: number | null;
  fileHashesAfter: Record<string, string>;
  durationMs: number;
  createdAt: string;
}

export interface LoopVerificationRecord {
  id: string;
  runId: string;
  taskId: string | null;
  projectId: string;
  verifierTool: string;
  commandOrCheck: string;
  inputSnapshotHash: string;
  passed: boolean;
  exitCode: number | null;
  stale: boolean;
  evidenceSummary: string;
  details: Record<string, unknown>;
  createdAt: string;
}

export interface LoopApprovalRecord {
  id: string;
  runId: string;
  taskId: string | null;
  projectId: string;
  ownerId: string;
  authorityLevel: AuthorityLevel;
  actionType: string;
  target: string;
  artifactHash: string;
  reason: string;
  status: "pending" | "approved" | "denied" | "stale";
  decidedAt: string | null;
  createdAt: string;
}

export interface LoopReviewRecord {
  id: string;
  runId: string;
  projectId: string;
  reviewerAgent: SpecializedAgentId;
  verdict: "approved" | "changes_requested" | "rejected";
  findings: string[];
  scopeVerified: boolean;
  securityChecked: boolean;
  summary: string;
  createdAt: string;
}

export type LoopDeliveryState =
  | "completed_verified"
  | "completed_with_warnings"
  | "blocked"
  | "failed"
  | "waiting_for_approval";

export interface LoopDeliveryRecord {
  id: string;
  runId: string;
  projectId: string;
  deliveryState: LoopDeliveryState;
  summary: string;
  changedFiles: Array<{ path: string; op: string; sha256?: string | null }>;
  verificationSummary: {
    total: number;
    passed: number;
    failed: number;
    stale: number;
  };
  reviewSummary: {
    verdict: string;
    findingsCount: number;
  } | null;
  unresolvedRisks: string[];
  createdAt: string;
}

export interface LoopQualityMetrics {
  totalRuns: number;
  completedVerifiedRuns: number;
  completedWithWarningsRuns: number;
  blockedRuns: number;
  failedRuns: number;
  verifiedCompletionRate: number;
  firstPassVerificationRate: number;
  repairSuccessRate: number;
  totalObservations: number;
  failedToolCallRate: number;
  staleVerificationRate: number;
  totalTokensUsed: number;
}
