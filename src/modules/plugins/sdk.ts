import { z } from "zod";
import type { SqlClient } from "../projects/projects.server.ts";
import { validateMcpEndpointUrl } from "../integrations/mcp-client.server.ts";

export const PluginIdSchema = z.enum(["whatsapp", "email", "slack", "github", "webhook"]);
export type PluginId = z.infer<typeof PluginIdSchema>;

export type PluginAuthorityLevel = 1 | 2 | 3 | 4 | 5;

export interface PluginToolOutput {
  ok: boolean;
  summary: string;
  data?: unknown;
  logs?: string[];
  error?: string;
}

export interface PluginExecutionContext {
  userId: string;
  projectId?: string | null;
  runId?: string | null;
  sql?: SqlClient;
  authMethod?: string;
  accountEmail?: string;
  accountLabel?: string;
  credentials: Record<string, unknown>;
  config: Record<string, unknown>;
  timeoutMs: number;
  signal: AbortSignal;
  fetchImpl: typeof fetch;
  log: (message: string) => void;
}

export interface PluginToolSpec<TInput extends z.ZodTypeAny = z.ZodTypeAny> {
  name: string;
  qualifiedName: string;
  description: string;
  inputSchema: TInput;
  authorityLevel: PluginAuthorityLevel;
  requiresApproval: boolean;
  execute: (input: z.infer<TInput>, ctx: PluginExecutionContext) => Promise<PluginToolOutput>;
}

export interface PluginVerificationResult {
  ok: boolean;
  pluginId: PluginId;
  detail: string;
  accountLabel?: string;
  metadata?: Record<string, unknown>;
}

export interface ThryvexaPluginAdapter {
  id: PluginId;
  name: string;
  description: string;
  connectorIds: readonly string[];
  tools: readonly PluginToolSpec<any>[];
  verifyConnection?: (ctx: PluginExecutionContext) => Promise<PluginVerificationResult>;
}

export interface PluginExecutionResult {
  ok: boolean;
  pluginId: PluginId;
  toolName: string;
  qualifiedName: string;
  requiresApproval?: boolean;
  approvalId?: string;
  artifactHash?: string;
  summary: string;
  data?: unknown;
  logs: string[];
  durationMs: number;
  error?: string;
}

export interface SerializedPluginToolSpec {
  name: string;
  qualifiedName: string;
  description: string;
  authorityLevel: PluginAuthorityLevel;
  requiresApproval: boolean;
  inputJsonSchema: Record<string, unknown>;
}

export interface SerializedPluginAdapter {
  id: PluginId;
  name: string;
  description: string;
  connectorIds: readonly string[];
  tools: SerializedPluginToolSpec[];
}

export function zodSchemaToJsonSchema(schema: z.ZodTypeAny): Record<string, unknown> {
  try {
    const generated = z.toJSONSchema(schema);
    if (generated && typeof generated === "object" && !Array.isArray(generated)) {
      return generated as Record<string, unknown>;
    }
  } catch {
    /* fallback below */
  }
  return { type: "object" };
}

export function serializePluginAdapter(adapter: ThryvexaPluginAdapter): SerializedPluginAdapter {
  return {
    id: adapter.id,
    name: adapter.name,
    description: adapter.description,
    connectorIds: adapter.connectorIds,
    tools: adapter.tools.map((tool) => ({
      name: tool.name,
      qualifiedName: tool.qualifiedName,
      description: tool.description,
      authorityLevel: tool.authorityLevel,
      requiresApproval: tool.requiresApproval,
      inputJsonSchema: zodSchemaToJsonSchema(tool.inputSchema),
    })),
  };
}

export function resolvePluginApiBaseUrl(
  inputOverride: string | undefined,
  ctxConfig: Record<string, unknown>,
  defaultBaseUrl: string,
): string {
  const candidate =
    inputOverride?.trim() ||
    (typeof ctxConfig.apiBaseUrl === "string" ? ctxConfig.apiBaseUrl.trim() : "") ||
    defaultBaseUrl;
  return candidate.replace(/\/+$/, "");
}

export async function validatePluginUrl(
  rawUrl: string,
  options?: { allowLocalhost?: boolean },
): Promise<string> {
  return validateMcpEndpointUrl(rawUrl, options);
}
