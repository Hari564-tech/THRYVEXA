import type { SqlClient } from "../projects/projects.server.ts";
import { emailPluginAdapter } from "./adapters/email.server.ts";
import { githubPluginAdapter } from "./adapters/github.server.ts";
import { slackPluginAdapter } from "./adapters/slack.server.ts";
import { webhookPluginAdapter } from "./adapters/webhook.server.ts";
import { whatsappPluginAdapter } from "./adapters/whatsapp.server.ts";
import {
  PluginNotFoundError,
  executeSandboxedPluginTool,
  verifySandboxedPluginConnection,
} from "./sandbox.server.ts";
import {
  serializePluginAdapter,
  zodSchemaToJsonSchema,
  type PluginAuthorityLevel,
  type PluginExecutionResult,
  type PluginId,
  type PluginToolSpec,
  type PluginVerificationResult,
  type SerializedPluginAdapter,
  type ThryvexaPluginAdapter,
} from "./sdk.ts";

const PLUGIN_ADAPTERS: readonly ThryvexaPluginAdapter[] = [
  whatsappPluginAdapter,
  emailPluginAdapter,
  slackPluginAdapter,
  githubPluginAdapter,
  webhookPluginAdapter,
];

const ADAPTER_MAP = new Map<PluginId, ThryvexaPluginAdapter>(
  PLUGIN_ADAPTERS.map((adapter) => [adapter.id, adapter]),
);

export interface PluginAgentToolDescriptor {
  qualifiedName: string;
  agentToolName: string;
  pluginId: PluginId;
  toolName: string;
  description: string;
  authorityLevel: PluginAuthorityLevel;
  requiresApproval: boolean;
  inputSchema: Record<string, unknown>;
}

export function getPluginAdapter(pluginId: string): ThryvexaPluginAdapter | null {
  return ADAPTER_MAP.get(pluginId as PluginId) ?? null;
}

export function listPluginAdapters(): SerializedPluginAdapter[] {
  return PLUGIN_ADAPTERS.map(serializePluginAdapter);
}

export function getPluginTool(
  pluginId: string,
  toolName: string,
): { adapter: ThryvexaPluginAdapter; tool: PluginToolSpec<any> } | null {
  const adapter = getPluginAdapter(pluginId);
  if (!adapter) return null;
  const cleanName = toolName.trim();
  const tool =
    adapter.tools.find((t) => t.name === cleanName || t.qualifiedName === cleanName) ?? null;
  return tool ? { adapter, tool } : null;
}

export function resolvePluginToolByQualifiedName(
  qualifiedName: string,
): { adapter: ThryvexaPluginAdapter; tool: PluginToolSpec<any> } | null {
  const clean = qualifiedName.trim();
  if (clean.startsWith("plugin__")) {
    const rest = clean.slice("plugin__".length);
    const sep = rest.indexOf("__");
    if (sep > 0) {
      return getPluginTool(rest.slice(0, sep), rest.slice(sep + 2));
    }
  }
  const dot = clean.indexOf(".");
  if (dot > 0) {
    return getPluginTool(clean.slice(0, dot), clean.slice(dot + 1));
  }
  return null;
}

export function listPluginAgentTools(): PluginAgentToolDescriptor[] {
  const out: PluginAgentToolDescriptor[] = [];
  for (const adapter of PLUGIN_ADAPTERS) {
    for (const tool of adapter.tools) {
      out.push({
        qualifiedName: tool.qualifiedName,
        agentToolName: `plugin__${adapter.id}__${tool.name}`,
        pluginId: adapter.id,
        toolName: tool.name,
        description: tool.description,
        authorityLevel: tool.authorityLevel,
        requiresApproval: tool.requiresApproval,
        inputSchema: zodSchemaToJsonSchema(tool.inputSchema),
      });
    }
  }
  return out;
}

export async function verifyPluginConnection(params: {
  pluginId: string;
  userId: string;
  timeoutMs?: number;
  sql?: SqlClient;
  fetchImpl?: typeof fetch;
  credentialsOverride?: Record<string, unknown>;
  configOverride?: Record<string, unknown>;
}): Promise<PluginVerificationResult> {
  const adapter = getPluginAdapter(params.pluginId);
  if (!adapter) {
    throw new PluginNotFoundError(`Unknown plugin "${params.pluginId}".`);
  }
  return verifySandboxedPluginConnection({
    adapter,
    userId: params.userId,
    timeoutMs: params.timeoutMs,
    sql: params.sql,
    fetchImpl: params.fetchImpl,
    credentialsOverride: params.credentialsOverride,
    configOverride: params.configOverride,
  });
}

export async function executePluginTool(params: {
  pluginId: string;
  toolName: string;
  userId: string;
  args?: unknown;
  projectId?: string | null;
  runId?: string | null;
  approvalId?: string | null;
  throwOnApprovalRequired?: boolean;
  timeoutMs?: number;
  sql?: SqlClient;
  fetchImpl?: typeof fetch;
  credentialsOverride?: Record<string, unknown>;
  configOverride?: Record<string, unknown>;
  authMethodOverride?: string;
  accountEmailOverride?: string;
  accountLabelOverride?: string;
}): Promise<PluginExecutionResult> {
  const resolved = getPluginTool(params.pluginId, params.toolName);
  if (!resolved) {
    throw new PluginNotFoundError(`Plugin tool "${params.pluginId}.${params.toolName}" not found.`);
  }
  return executeSandboxedPluginTool({
    adapter: resolved.adapter,
    tool: resolved.tool,
    userId: params.userId,
    args: params.args,
    projectId: params.projectId,
    runId: params.runId,
    approvalId: params.approvalId,
    throwOnApprovalRequired: params.throwOnApprovalRequired,
    timeoutMs: params.timeoutMs,
    sql: params.sql,
    fetchImpl: params.fetchImpl,
    credentialsOverride: params.credentialsOverride,
    configOverride: params.configOverride,
    authMethodOverride: params.authMethodOverride,
    accountEmailOverride: params.accountEmailOverride,
    accountLabelOverride: params.accountLabelOverride,
  });
}
