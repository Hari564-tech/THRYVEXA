import { z } from "zod";
import { AgentIdSchema } from "../agents/types.ts";
import { VERIFICATION_STATES } from "../shared/contracts.ts";

export const TaskLifecycleStatusSchema = z.enum([
  "pending",
  "ready",
  "running",
  "awaiting_approval",
  "completed",
  "verified",
  "failed",
  "cancelled",
]);

export type TaskLifecycleStatus = z.infer<typeof TaskLifecycleStatusSchema>;

export const TaskNodeSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1).max(200),
  description: z.string().max(4000).default(""),
  assignedAgent: AgentIdSchema,
  modelId: z.string().max(140).nullable().optional(),
  dependsOn: z.array(z.string()).default([]),
  writePaths: z.array(z.string()).default([]),
  verificationStage: z.enum(VERIFICATION_STATES).default("planned"),
  status: TaskLifecycleStatusSchema.default("pending"),
  iterationCount: z.number().int().nonnegative().default(0),
  maxIterations: z.number().int().positive().default(5),
  worktreeBranch: z.string().nullable().default(null),
  error: z.string().nullable().default(null),
});

export type TaskNode = z.infer<typeof TaskNodeSchema>;

export const ExecutionBudgetSchema = z.object({
  maxTotalIterations: z.number().int().positive().default(40),
  usedIterations: z.number().int().nonnegative().default(0),
  maxTotalTokens: z.number().int().positive().default(250_000),
  usedTokens: z.number().int().nonnegative().default(0),
  maxEstimatedCostUsd: z.number().nonnegative().default(1.0),
  estimatedCostUsd: z.number().nonnegative().default(0),
  maxDurationMs: z.number().int().positive().default(600_000),
  startedAt: z.number().nonnegative().default(0),
});

export type ExecutionBudget = z.infer<typeof ExecutionBudgetSchema>;

export interface PlanValidationResult {
  valid: boolean;
  errors: string[];
  topologicalOrder: string[];
}

export interface VerificationBreakdown {
  total: number;
  planned: number;
  generated: number;
  executed: number;
  tested: number;
  verified: number;
  failed: number;
  blocked: number;
  allVerified: boolean;
}
