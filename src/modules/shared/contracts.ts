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

// ── THRYVEXA v2 Shared Contracts ──────────────────────────────────────────────

export const ApprovalSourceSchema = z.enum([
  "workspace_agent",
  "loop_engine",
  "terminal",
  "plugin",
  "deploy",
  "mcp",
]);

export type ApprovalSource = z.infer<typeof ApprovalSourceSchema>;

export const ApprovalStatusSchema = z.enum(["pending", "approved", "denied", "expired"]);

export type ApprovalStatus = z.infer<typeof ApprovalStatusSchema>;

export const ApprovalAuthorityLevelSchema = z.union([
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
  z.literal(5),
]);

export type ApprovalAuthorityLevel = z.infer<typeof ApprovalAuthorityLevelSchema>;

export const ApprovalRequestInputSchema = z.object({
  userId: z.string().min(1),
  projectId: z.string().min(1).nullable().optional(),
  source: ApprovalSourceSchema,
  runId: z.string().min(1).nullable().optional(),
  actionType: z.string().min(1).max(120),
  authorityLevel: ApprovalAuthorityLevelSchema,
  target: z.string().min(1).max(1024),
  payloadPreview: z.string().max(8000).default(""),
  artifactHash: z.string().min(1).max(256),
});

export type ApprovalRequestInput = z.infer<typeof ApprovalRequestInputSchema>;

export const ApprovalRecordSchema = z.object({
  id: z.string().min(1),
  userId: z.string().min(1),
  projectId: z.string().nullable(),
  source: ApprovalSourceSchema,
  runId: z.string().nullable(),
  actionType: z.string().min(1),
  authorityLevel: ApprovalAuthorityLevelSchema,
  target: z.string(),
  payloadPreview: z.string(),
  artifactHash: z.string(),
  status: ApprovalStatusSchema,
  decisionNote: z.string().nullable(),
  decidedAt: z.string().nullable(),
  createdAt: z.string(),
});

export type ApprovalRecord = z.infer<typeof ApprovalRecordSchema>;

export const ApprovalDecisionInputSchema = z.object({
  id: z.string().min(1),
  decision: z.enum(["approved", "denied"]),
  note: z.string().max(1000).optional(),
});

export type ApprovalDecisionInput = z.infer<typeof ApprovalDecisionInputSchema>;

export const SkillCategorySchema = z.enum([
  "ui-ux",
  "fullstack",
  "backend-db",
  "security",
  "testing",
  "devops",
  "custom",
]);

export type SkillCategory = z.infer<typeof SkillCategorySchema>;

export const SkillSourceTypeSchema = z.enum(["bundled", "workspace", "user"]);

export type SkillSourceType = z.infer<typeof SkillSourceTypeSchema>;

export const SkillManifestSchema = z.object({
  slug: z.string().min(1).max(120),
  name: z.string().min(1).max(160),
  description: z.string().max(2000).default(""),
  category: SkillCategorySchema,
  triggers: z.array(z.string()).default([]),
  tags: z.array(z.string()).default([]),
  tools: z.array(z.string()).default([]),
  version: z.string().min(1).default("1.0.0"),
  sourceType: SkillSourceTypeSchema,
  sourcePath: z.string().min(1),
  enabled: z.boolean().default(true),
  instructions: z.string().default(""),
  updatedAt: z.string(),
});

export type SkillManifest = z.infer<typeof SkillManifestSchema>;

export const AgentsInstructionFileSchema = z.object({
  relativePath: z.string().min(1),
  byteLength: z.number().int().nonnegative(),
  sha256: z.string().min(1),
});

export const AgentsInstructionSetSchema = z.object({
  workspaceRoot: z.string(),
  files: z.array(AgentsInstructionFileSchema).default([]),
  buildCommands: z.array(z.string()).default([]),
  conventions: z.array(z.string()).default([]),
  prohibitedActions: z.array(z.string()).default([]),
  rawMarkdown: z.string().default(""),
  wrappedPromptBlock: z.string().default(""),
  loadedAt: z.string(),
});

export type AgentsInstructionSet = z.infer<typeof AgentsInstructionSetSchema>;

export const AgentCapabilityPermissionsSchema = z.object({
  read: z.boolean().default(true),
  write: z.boolean().default(true),
  terminal: z.boolean().default(true),
  mcp: z.boolean().default(true),
  plugins: z.boolean().default(false),
  deploy: z.boolean().default(false),
  browser: z.boolean().default(true),
});

export type AgentCapabilityPermissions = z.infer<typeof AgentCapabilityPermissionsSchema>;

export const DEFAULT_AGENT_CAPABILITY_PERMISSIONS: AgentCapabilityPermissions = {
  read: true,
  write: true,
  terminal: true,
  mcp: true,
  plugins: false,
  deploy: false,
  browser: true,
};

export const FallbackPolicySchema = z.enum(["auto", "hybrid", "local_only", "cloud_only"]);

export type FallbackPolicy = z.infer<typeof FallbackPolicySchema>;

export const McpTransportSchema = z.enum(["stdio", "sse", "streamable_http"]);

export type McpTransport = z.infer<typeof McpTransportSchema>;

export const McpApprovalPolicySchema = z.enum(["always", "mutating", "never"]);

export type McpApprovalPolicy = z.infer<typeof McpApprovalPolicySchema>;

export const McpServerConfigSchema = z.object({
  id: z.string().min(1),
  userId: z.string().min(1),
  name: z.string().min(1).max(120),
  transport: McpTransportSchema,
  command: z.string().nullable().default(null),
  args: z.array(z.string()).default([]),
  url: z.string().nullable().default(null),
  allowLocalhost: z.boolean().default(false),
  enabled: z.boolean().default(true),
  allowedTools: z.array(z.string()).default(["*"]),
  approvalPolicy: McpApprovalPolicySchema.default("mutating"),
  lastStatus: z.string().default("disconnected"),
  lastError: z.string().nullable().default(null),
  hasHeaders: z.boolean().default(false),
  hasEnv: z.boolean().default(false),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type McpServerConfig = z.infer<typeof McpServerConfigSchema>;

export const DeploymentTargetSchema = z.enum([
  "vercel",
  "netlify",
  "cloudflare",
  "docker",
  "github",
]);

export type DeploymentTarget = z.infer<typeof DeploymentTargetSchema>;

export const DeploymentEnvironmentSchema = z.enum(["preview", "production"]);

export type DeploymentEnvironment = z.infer<typeof DeploymentEnvironmentSchema>;

export const DeploymentStatusSchema = z.enum([
  "pending_approval",
  "building",
  "succeeded",
  "failed",
  "cancelled",
]);

export type DeploymentStatus = z.infer<typeof DeploymentStatusSchema>;

export const DeploymentRecordSchema = z.object({
  id: z.string().min(1),
  userId: z.string().min(1),
  projectId: z.string().min(1),
  target: DeploymentTargetSchema,
  environment: DeploymentEnvironmentSchema,
  status: DeploymentStatusSchema,
  deploymentUrl: z.string().nullable().default(null),
  externalId: z.string().nullable().default(null),
  commitSha: z.string().nullable().default(null),
  buildLogs: z.string().default(""),
  envKeys: z.array(z.string()).default([]),
  error: z.string().nullable().default(null),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type DeploymentRecord = z.infer<typeof DeploymentRecordSchema>;

export const ProjectEnvVarSummarySchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1),
  target: DeploymentTargetSchema,
  environment: DeploymentEnvironmentSchema,
  envKey: z.string().min(1).max(160),
  maskedValue: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type ProjectEnvVarSummary = z.infer<typeof ProjectEnvVarSummarySchema>;
