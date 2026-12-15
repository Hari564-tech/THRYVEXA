import type { SqlClient } from "../projects/projects.server.ts";
import { getConnectorCredentialsForPlugin } from "../connectors/connectors.server.ts";
import {
  computeApprovalArtifactHash,
  createApprovalRequest,
  requireApprovedArtifact,
} from "../security/approvals.server.ts";
import { redactSecrets, redactUnknown } from "../security/redact.ts";
import type {
  PluginExecutionContext,
  PluginExecutionResult,
  PluginToolSpec,
  PluginVerificationResult,
  ThryvexaPluginAdapter,
} from "./sdk.ts";

export class PluginValidationError extends Error {
  readonly status = 400;
  constructor(message: string) {
    super(message);
    this.name = "PluginValidationError";
  }
}

export class PluginNotFoundError extends Error {
  readonly status = 404;
  constructor(message = "Plugin or tool not found.") {
    super(message);
    this.name = "PluginNotFoundError";
  }
}

export class PluginApprovalRequiredError extends Error {
  readonly status = 409;
  readonly approvalId: string;
  readonly artifactHash: string;
  constructor(message: string, approvalId: string, artifactHash: string) {
    super(message);
    this.name = "PluginApprovalRequiredError";
    this.approvalId = approvalId;
    this.artifactHash = artifactHash;
  }
}

export class PluginTimeoutError extends Error {
  readonly status = 504;
  constructor(message: string) {
    super(message);
    this.name = "PluginTimeoutError";
  }
}

async function resolveSql(sqlOverride?: SqlClient): Promise<SqlClient> {
  if (sqlOverride) return sqlOverride;
  const { getSql } = await import("../../lib/db.ts");
  return getSql();
}

export interface ExecutePluginToolParams {
  adapter: ThryvexaPluginAdapter;
  tool: PluginToolSpec<any>;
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
}

export async function executeSandboxedPluginTool(
  params: ExecutePluginToolParams,
): Promise<PluginExecutionResult> {
  const start = Date.now();
  const { adapter, tool } = params;
  const parsed = tool.inputSchema.safeParse(params.args ?? {});
  if (!parsed.success) {
    throw new PluginValidationError(
      redactSecrets(parsed.error.issues[0]?.message || `Invalid arguments for ${tool.qualifiedName}.`),
    );
  }
  const cleanArgs = parsed.data;
  const logs: string[] = [];
  const log = (msg: string) => {
    const clean = redactSecrets(String(msg)).slice(0, 1000);
    if (clean && logs.length < 200) logs.push(clean);
  };

  // Fail-closed HITL Gate BEFORE loading credentials or executing any network egress
  if (tool.requiresApproval) {
    const artifactHash = computeApprovalArtifactHash({
      pluginId: adapter.id,
      toolName: tool.name,
      args: cleanArgs,
    });
    const sql = await resolveSql(params.sql);

    if (params.approvalId?.trim()) {
      await requireApprovedArtifact(
        {
          approvalId: params.approvalId.trim(),
          userId: params.userId,
          artifactHash,
          source: "plugin",
        },
        sql,
      );
      log(`Verified HITL approval ${params.approvalId.trim()} for ${tool.qualifiedName}`);
    } else {
      const approval = await createApprovalRequest(
        {
          userId: params.userId,
          projectId: params.projectId ?? null,
          source: "plugin",
          runId: params.runId ?? null,
          actionType: tool.qualifiedName,
          authorityLevel: tool.authorityLevel,
          target: tool.qualifiedName,
          payloadPreview: redactSecrets(JSON.stringify(cleanArgs, null, 2)),
          artifactHash,
        },
        sql,
      );
      if (params.throwOnApprovalRequired) {
        throw new PluginApprovalRequiredError(
          `Plugin tool "${tool.qualifiedName}" requires human approval before outbound execution.`,
          approval.id,
          artifactHash,
        );
      }
      return {
        ok: false,
        pluginId: adapter.id,
        toolName: tool.name,
        qualifiedName: tool.qualifiedName,
        requiresApproval: true,
        approvalId: approval.id,
        artifactHash,
        summary: `Human approval required before executing ${tool.qualifiedName}.`,
        logs,
        durationMs: Date.now() - start,
        error: `Approval required before executing outbound plugin tool "${tool.qualifiedName}".`,
      };
    }
  }

  let authMethod = params.authMethodOverride ?? "none";
  let accountEmail = params.accountEmailOverride ?? "";
  let accountLabel = params.accountLabelOverride ?? "";
  let credentials = params.credentialsOverride ?? {};
  let config = params.configOverride ?? {};

  if (!params.credentialsOverride) {
    const sql = await resolveSql(params.sql);
    const resolved = await getConnectorCredentialsForPlugin(sql, params.userId, adapter.id);
    authMethod = params.authMethodOverride ?? resolved.authMethod;
    accountEmail = params.accountEmailOverride ?? resolved.accountEmail;
    accountLabel = params.accountLabelOverride ?? resolved.accountLabel;
    credentials = resolved.credentials;
    config = { ...resolved.config, ...config };
  }

  const timeoutMs = Math.min(Math.max(Number(params.timeoutMs) || 15_000, 500), 60_000);
  const controller = new AbortController();
  const ctx: PluginExecutionContext = {
    userId: params.userId,
    projectId: params.projectId ?? null,
    runId: params.runId ?? null,
    sql: params.sql,
    authMethod,
    accountEmail,
    accountLabel,
    credentials,
    config,
    timeoutMs,
    signal: controller.signal,
    fetchImpl: params.fetchImpl ?? fetch,
    log,
  };

  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new PluginTimeoutError(`Plugin tool "${tool.qualifiedName}" timed out after ${timeoutMs}ms.`));
      }, timeoutMs);
    });

    const rawOut = await Promise.race([tool.execute(cleanArgs, ctx), timeoutPromise]);
    if (timer) clearTimeout(timer);

    const mergedLogs = [
      ...logs,
      ...(rawOut.logs ?? []).map((line) => redactSecrets(String(line))),
    ].slice(0, 200);

    return {
      ok: Boolean(rawOut.ok),
      pluginId: adapter.id,
      toolName: tool.name,
      qualifiedName: tool.qualifiedName,
      summary: redactSecrets(rawOut.summary || (rawOut.ok ? "Completed." : "Failed.")),
      data: rawOut.data !== undefined ? redactUnknown(rawOut.data) : undefined,
      logs: mergedLogs,
      durationMs: Date.now() - start,
      ...(rawOut.error ? { error: redactSecrets(rawOut.error) } : {}),
    };
  } catch (err) {
    if (timer) clearTimeout(timer);
    const msg = redactSecrets(err instanceof Error ? err.message : "Plugin execution failed.");
    log(`Error: ${msg}`);
    return {
      ok: false,
      pluginId: adapter.id,
      toolName: tool.name,
      qualifiedName: tool.qualifiedName,
      summary: msg,
      logs,
      durationMs: Date.now() - start,
      error: msg,
    };
  }
}

export async function verifySandboxedPluginConnection(params: {
  adapter: ThryvexaPluginAdapter;
  userId: string;
  timeoutMs?: number;
  sql?: SqlClient;
  fetchImpl?: typeof fetch;
  credentialsOverride?: Record<string, unknown>;
  configOverride?: Record<string, unknown>;
}): Promise<PluginVerificationResult> {
  const { adapter } = params;
  if (!adapter.verifyConnection) {
    return { ok: true, pluginId: adapter.id, detail: `${adapter.name} adapter available.` };
  }

  let authMethod = "none";
  let accountEmail = "";
  let accountLabel = "";
  let credentials = params.credentialsOverride ?? {};
  let config = params.configOverride ?? {};

  if (!params.credentialsOverride) {
    const sql = await resolveSql(params.sql);
    const resolved = await getConnectorCredentialsForPlugin(sql, params.userId, adapter.id);
    authMethod = resolved.authMethod;
    accountEmail = resolved.accountEmail;
    accountLabel = resolved.accountLabel;
    credentials = resolved.credentials;
    config = { ...resolved.config, ...config };
  }

  const timeoutMs = Math.min(Math.max(Number(params.timeoutMs) || 12_000, 500), 30_000);
  const controller = new AbortController();
  const logs: string[] = [];
  const ctx: PluginExecutionContext = {
    userId: params.userId,
    sql: params.sql,
    authMethod,
    accountEmail,
    accountLabel,
    credentials,
    config,
    timeoutMs,
    signal: controller.signal,
    fetchImpl: params.fetchImpl ?? fetch,
    log: (m) => {
      if (logs.length < 100) logs.push(redactSecrets(m));
    },
  };

  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const res = await Promise.race([
      adapter.verifyConnection(ctx),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new PluginTimeoutError(`Plugin verification timed out after ${timeoutMs}ms.`));
        }, timeoutMs);
      }),
    ]);
    if (timer) clearTimeout(timer);
    return {
      ...res,
      detail: redactSecrets(res.detail),
      accountLabel: res.accountLabel ? redactSecrets(res.accountLabel) : undefined,
      metadata: res.metadata ? redactUnknown(res.metadata) : undefined,
    };
  } catch (err) {
    if (timer) clearTimeout(timer);
    return {
      ok: false,
      pluginId: adapter.id,
      detail: redactSecrets(err instanceof Error ? err.message : "Verification failed."),
    };
  }
}
