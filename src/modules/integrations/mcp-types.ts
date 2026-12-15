import { z } from "zod";
import {
  McpApprovalPolicySchema,
  McpServerConfigSchema,
  McpTransportSchema,
  type McpApprovalPolicy,
  type McpServerConfig,
  type McpTransport,
} from "../shared/contracts.ts";

export {
  McpApprovalPolicySchema,
  McpServerConfigSchema,
  McpTransportSchema,
  type McpApprovalPolicy,
  type McpServerConfig,
  type McpTransport,
};

export class McpSecurityError extends Error {
  readonly status = 403;
  constructor(message: string) {
    super(message);
    this.name = "McpSecurityError";
  }
}

export class McpApprovalRequiredError extends Error {
  readonly status = 409;
  readonly approvalId?: string;
  readonly artifactHash?: string;
  constructor(message: string, details?: { approvalId?: string; artifactHash?: string }) {
    super(message);
    this.name = "McpApprovalRequiredError";
    this.approvalId = details?.approvalId;
    this.artifactHash = details?.artifactHash;
  }
}

export class McpValidationError extends Error {
  readonly status = 400;
  constructor(message: string) {
    super(message);
    this.name = "McpValidationError";
  }
}

export class McpNotFoundError extends Error {
  readonly status = 404;
  constructor(message = "MCP server not found.") {
    super(message);
    this.name = "McpNotFoundError";
  }
}

export class McpTransportError extends Error {
  readonly status = 502;
  constructor(message: string) {
    super(message);
    this.name = "McpTransportError";
  }
}

const RecordStringSchema = z.record(z.string().min(1).max(160), z.string().max(8000));

export const CreateMcpServerInputSchema = z
  .object({
    name: z.string().trim().min(1, "Server name is required.").max(120),
    transport: McpTransportSchema,
    command: z.string().trim().max(300).nullable().optional(),
    args: z.array(z.string().max(1000)).max(64).optional().default([]),
    url: z.string().trim().max(500).nullable().optional(),
    allowLocalhost: z.boolean().optional().default(false),
    headers: RecordStringSchema.optional(),
    env: RecordStringSchema.optional(),
    enabled: z.boolean().optional().default(true),
    allowedTools: z.array(z.string().trim().min(1).max(160)).max(200).optional().default(["*"]),
    approvalPolicy: McpApprovalPolicySchema.optional().default("mutating"),
  })
  .superRefine((val, ctx) => {
    if (val.transport === "stdio") {
      if (!val.command || !val.command.trim()) {
        ctx.addIssue({
          code: "custom",
          path: ["command"],
          message: "Executable command is required for stdio MCP servers.",
        });
      }
    } else if (!val.url || !val.url.trim()) {
      ctx.addIssue({
        code: "custom",
        path: ["url"],
        message: "Endpoint URL is required for SSE and Streamable HTTP MCP servers.",
      });
    }
  });

export type CreateMcpServerInput = z.infer<typeof CreateMcpServerInputSchema>;

export const UpdateMcpServerInputSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  transport: McpTransportSchema.optional(),
  command: z.string().trim().max(300).nullable().optional(),
  args: z.array(z.string().max(1000)).max(64).optional(),
  url: z.string().trim().max(500).nullable().optional(),
  allowLocalhost: z.boolean().optional(),
  headers: RecordStringSchema.optional(),
  env: RecordStringSchema.optional(),
  clearHeaders: z.boolean().optional(),
  clearEnv: z.boolean().optional(),
  enabled: z.boolean().optional(),
  allowedTools: z.array(z.string().trim().min(1).max(160)).max(200).optional(),
  approvalPolicy: McpApprovalPolicySchema.optional(),
});

export type UpdateMcpServerInput = z.infer<typeof UpdateMcpServerInputSchema>;

export interface McpToolAnnotations {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export interface McpToolDescriptor {
  name: string;
  description: string;
  inputSchema?: Record<string, unknown>;
  annotations?: McpToolAnnotations;
}

export interface McpResourceDescriptor {
  uri: string;
  name: string;
  description?: string;
  mimeType?: string;
}

export interface McpResourceContent {
  uri: string;
  mimeType?: string;
  text?: string;
  blob?: string;
}

export interface McpPromptArgument {
  name: string;
  description?: string;
  required?: boolean;
}

export interface McpPromptDescriptor {
  name: string;
  description?: string;
  arguments?: McpPromptArgument[];
}

export interface McpPromptMessage {
  role: string;
  content: unknown;
}

export interface McpListResult {
  ok: boolean;
  serverName?: string;
  serverVersion?: string;
  tools: McpToolDescriptor[];
  logs?: string[];
  error?: string;
}

export interface McpInspectResult {
  ok: boolean;
  serverName?: string;
  serverVersion?: string;
  protocolVersion?: string;
  capabilities?: Record<string, unknown>;
  tools: McpToolDescriptor[];
  resources: McpResourceDescriptor[];
  prompts: McpPromptDescriptor[];
  logs: string[];
  error?: string;
}

export interface McpCallResult {
  ok: boolean;
  toolName: string;
  output: unknown;
  isError?: boolean;
  requiresApproval?: boolean;
  approvalId?: string;
  artifactHash?: string;
  logs?: string[];
  error?: string;
}

export interface McpResourceReadResult {
  ok: boolean;
  uri: string;
  contents: McpResourceContent[];
  logs?: string[];
  error?: string;
}

export interface McpPromptGetResult {
  ok: boolean;
  name: string;
  description?: string;
  messages: McpPromptMessage[];
  logs?: string[];
  error?: string;
}

export interface McpServerTarget {
  id?: string;
  userId?: string;
  name?: string;
  transport: McpTransport;
  command?: string | null;
  args?: string[];
  url?: string | null;
  allowLocalhost?: boolean;
  headers?: Record<string, string>;
  env?: Record<string, string>;
  token?: string;
  allowedTools?: string[];
  approvalPolicy?: McpApprovalPolicy;
  configHash?: string;
}

export interface McpAgentToolSpec {
  qualifiedName: string;
  serverId: string;
  serverName: string;
  serverSlug: string;
  toolName: string;
  description: string;
  inputSchema?: Record<string, unknown>;
  approvalPolicy: McpApprovalPolicy;
  isMutating: boolean;
}

export function slugifyMcpServerName(name: string): string {
  const clean = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48);
  return clean || "mcp_server";
}
