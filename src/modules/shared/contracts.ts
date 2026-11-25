import { z } from "zod";

export const VERIFICATION_STATES = [
  "planned",
  "generated",
  "executed",
  "tested",
  "verified",
  "failed",
  "blocked",
] as const;

export type VerificationStage = (typeof VERIFICATION_STATES)[number];

export const CommandSafetyTierSchema = z.enum([
  "safe_read",
  "workspace_build_test",
  "approval_required",
  "blocked",
]);

export type CommandSafetyTier = z.infer<typeof CommandSafetyTierSchema>;

export const ApprovalActionTypeSchema = z.enum([
  "file_delete",
  "file_overwrite_conflict",
  "protected_path_write",
  "command_execution",
  "git_push",
  "git_destructive",
  "deployment",
  "external_data_transfer",
]);

export type ApprovalActionType = z.infer<typeof ApprovalActionTypeSchema>;

export const IdeProjectSchema = z.object({
  id: z.string().min(1),
  ownerId: z.string().min(1),
  name: z.string().min(1).max(120),
  description: z.string().max(4000).default(""),
  workspacePath: z.string().max(512).nullable().default(null),
  defaultBranch: z.string().max(120).default("main"),
  techStack: z.array(z.string().max(60)).max(30).default([]),
  createdAt: z.number(),
  updatedAt: z.number(),
});

export type IdeProject = z.infer<typeof IdeProjectSchema>;

export const IdeFileNodeSchema: z.ZodType<{
  name: string;
  path: string;
  kind: "file" | "directory";
  size?: number;
  language?: string;
  children?: unknown[];
}> = z.object({
  name: z.string().min(1),
  path: z.string().min(1),
  kind: z.enum(["file", "directory"]),
  size: z.number().nonnegative().optional(),
  language: z.string().optional(),
  children: z.lazy(() => z.array(IdeFileNodeSchema)).optional(),
});

export const FileDiffSchema = z.object({
  path: z.string().min(1),
  operation: z.enum(["create", "modify", "delete", "rename"]),
  beforeHash: z.string().nullable(),
  afterHash: z.string().nullable(),
  patch: z.string(),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
});

export type FileDiff = z.infer<typeof FileDiffSchema>;

export const ChangeSetSchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1),
  runId: z.string().nullable(),
  taskId: z.string().nullable(),
  agentId: z.string().min(1),
  summary: z.string().min(1).max(400),
  diffs: z.array(FileDiffSchema),
  status: z.enum(["pending_review", "applied", "rolled_back", "rejected"]),
  createdAt: z.number(),
});

export type ChangeSet = z.infer<typeof ChangeSetSchema>;

export const ApprovalRequestSchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1),
  runId: z.string().min(1),
  taskId: z.string().nullable(),
  agentId: z.string().min(1),
  actionType: ApprovalActionTypeSchema,
  title: z.string().min(1).max(160),
  detail: z.string().max(2000),
  target: z.string().max(512),
  status: z.enum(["pending", "approved", "denied", "expired"]),
  createdAt: z.number(),
  decidedAt: z.number().nullable().default(null),
});

export type ApprovalRequest = z.infer<typeof ApprovalRequestSchema>;

export const CommandResultSchema = z.object({
  command: z.string(),
  cwd: z.string(),
  tier: CommandSafetyTierSchema,
  exitCode: z.number().int().nullable(),
  timedOut: z.boolean(),
  durationMs: z.number().nonnegative(),
  stdout: z.string(),
  stderr: z.string(),
  truncated: z.boolean().default(false),
});

export type CommandResult = z.infer<typeof CommandResultSchema>;

export const AuditLogEntrySchema = z.object({
  id: z.string().min(1),
  userId: z.string().min(1),
  projectId: z.string().nullable(),
  actorType: z.enum(["user", "agent", "system"]),
  actorId: z.string().min(1),
  eventType: z.string().min(1),
  severity: z.enum(["info", "warning", "critical"]),
  summary: z.string().min(1).max(500),
  metadata: z.record(z.string(), z.unknown()).default({}),
  createdAt: z.number(),
});

export type AuditLogEntry = z.infer<typeof AuditLogEntrySchema>;
