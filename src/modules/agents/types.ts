import { z } from "zod";
import { RoutingModeSchema, type RoutingMode } from "../model-gateway/types.ts";
import {
  AgentCapabilityPermissionsSchema,
  DEFAULT_AGENT_CAPABILITY_PERMISSIONS,
  type AgentCapabilityPermissions,
} from "../shared/contracts.ts";

export {
  AgentCapabilityPermissionsSchema,
  DEFAULT_AGENT_CAPABILITY_PERMISSIONS,
  type AgentCapabilityPermissions,
};

export const SPECIALIZED_AGENT_IDS = [
  "supervisor",
  "planner",
  "architect",
  "researcher",
  "ui-ux",
  "frontend",
  "backend",
  "database",
  "debugger",
  "testing",
  "browser",
  "security",
  "code-review",
  "devops",
  "documentation",
] as const;

export const AgentIdSchema = z.enum(SPECIALIZED_AGENT_IDS);
export type SpecializedAgentId = z.infer<typeof AgentIdSchema>;

export const AgentToolPermissionSchema = z.enum([
  "workspace_read",
  "workspace_write",
  "workspace_search",
  "diff_propose",
  "terminal_read",
  "terminal_build_test",
  "terminal_install_approval",
  "browser_inspect",
  "browser_interact",
  "git_read",
  "git_commit",
  "git_push_approval",
  "db_schema_read",
  "db_migration_write",
  "web_docs_search",
  "delegate_agents",
  "mcp_scoped_call",
  "deploy_prepare_approval",
]);

export type AgentToolPermission = z.infer<typeof AgentToolPermissionSchema>;

export const AgentMemoryScopeSchema = z.enum([
  "project_full",
  "architecture_decisions",
  "files_and_symbols",
  "test_and_errors",
  "security_findings",
  "deployment_config",
]);

export type AgentMemoryScope = z.infer<typeof AgentMemoryScopeSchema>;

export const AgentFailurePolicySchema = z.enum([
  "retry_then_fallback_model",
  "escalate_to_supervisor",
  "block_release",
  "require_human_approval",
]);

export type AgentFailurePolicy = z.infer<typeof AgentFailurePolicySchema>;

export const AgentExecutionStateSchema = z.enum([
  "idle",
  "queued",
  "thinking",
  "executing_tool",
  "awaiting_approval",
  "completed",
  "failed",
  "cancelled",
]);

export type AgentExecutionState = z.infer<typeof AgentExecutionStateSchema>;

export const AgentDefinitionSchema = z.object({
  id: AgentIdSchema,
  name: z.string().min(1).max(60),
  role: z.string().min(1).max(80),
  description: z.string().min(1).max(400),
  systemPrompt: z.string().min(20),
  defaultRoutingMode: RoutingModeSchema,
  preferredModelId: z.string().optional(),
  requireTools: z.boolean().default(true),
  requireStructuredOutput: z.boolean().default(true),
  requireVision: z.boolean().default(false),
  toolPermissions: z.array(AgentToolPermissionSchema),
  inputSchemaSummary: z.string().min(1),
  outputSchemaSummary: z.string().min(1),
  memoryScope: z.array(AgentMemoryScopeSchema).min(1),
  maxIterations: z.number().int().min(1).max(25),
  timeoutMs: z.number().int().min(5_000).max(600_000),
  retryPolicy: z.object({
    maxRetries: z.number().int().min(0).max(4),
    backoffMs: z.number().int().min(250).max(15_000),
  }),
  failurePolicy: AgentFailurePolicySchema,
  /** @deprecated Legacy UI compatibility field; will be removed in M6. */
  legacyBotId: z.string().optional(),
});

export type AgentDefinition = z.infer<typeof AgentDefinitionSchema>;

export interface CustomAgentToolPermissionRecord {
  toolName: string;
  allowed: boolean;
  requiresApproval: boolean;
}

export interface CustomAgentVersionRecord {
  id: string;
  agentId: string;
  version: number;
  systemPrompt: string;
  routingMode: RoutingMode;
  modelId: string | null;
  memoryScopes: string[];
  temperature: number;
  maxTokens: number;
  agentsRules: string;
  skillSlugs: string[];
  mcpServerIds: string[];
  createdAt: string;
}

export interface CustomAgentRecord {
  id: string;
  ownerId: string;
  slug: string;
  name: string;
  role: string;
  description: string;
  enabled: boolean;
  activeVersion: number;
  systemPrompt: string;
  routingMode: RoutingMode;
  modelId: string | null;
  memoryScopes: string[];
  agentsRules: string;
  skillSlugs: string[];
  mcpServerIds: string[];
  capabilityPermissions: AgentCapabilityPermissions;
  temperature: number;
  maxTokens: number;
  toolPermissions: CustomAgentToolPermissionRecord[];
  createdAt: string;
  updatedAt: string;
}
