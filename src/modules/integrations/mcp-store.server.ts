import { randomUUID } from "node:crypto";
import net from "node:net";
import { isPrivateOrMetadataIp } from "../browser-tools/qa.server.ts";
import type { SqlClient } from "../projects/projects.server.ts";
import { redactSecrets } from "../security/redact.ts";
import { decryptVaultJson, encryptVaultJson } from "../security/vault.server.ts";
import {
  computeMcpConfigHash,
  evictMcpStdioProcessesForServer,
  isAlwaysBlockedLinkLocalOrMetadataIp,
  validateStdioCommand,
} from "./mcp-client.server.ts";
import {
  CreateMcpServerInputSchema,
  McpNotFoundError,
  McpSecurityError,
  McpValidationError,
  UpdateMcpServerInputSchema,
  type McpApprovalPolicy,
  type McpServerConfig,
  type McpServerTarget,
  type McpTransport,
} from "./mcp-types.ts";

interface RawMcpServerRow {
  id: string;
  user_id: string;
  name: string;
  transport: string;
  command: string | null;
  args_json: string;
  url: string | null;
  allow_localhost: boolean;
  encrypted_headers: string | null;
  encrypted_env: string | null;
  enabled: boolean;
  allowed_tools_json: string;
  approval_policy: string;
  last_status: string;
  last_error: string | null;
  created_at: unknown;
  updated_at: unknown;
}

async function resolveSql(sqlOverride?: SqlClient): Promise<SqlClient> {
  if (sqlOverride) return sqlOverride;
  const { getSql } = await import("../../lib/db.ts");
  return getSql();
}

function isoString(v: unknown): string {
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "string" && v) return v;
  return new Date().toISOString();
}

function parseJsonStringArray(raw: string | null | undefined, fallback: string[] = []): string[] {
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : fallback;
  } catch {
    return fallback;
  }
}

function toMcpServerConfig(row: RawMcpServerRow): McpServerConfig {
  return {
    id: row.id,
    userId: row.user_id,
    name: row.name,
    transport: row.transport as McpTransport,
    command: row.command ?? null,
    args: parseJsonStringArray(row.args_json, []),
    url: row.url ?? null,
    allowLocalhost: Boolean(row.allow_localhost),
    enabled: Boolean(row.enabled),
    allowedTools: parseJsonStringArray(row.allowed_tools_json, ["*"]),
    approvalPolicy: (row.approval_policy as McpApprovalPolicy) || "mutating",
    lastStatus: row.last_status || "disconnected",
    lastError: row.last_error ? redactSecrets(row.last_error) : null,
    hasHeaders: Boolean(row.encrypted_headers),
    hasEnv: Boolean(row.encrypted_env),
    createdAt: isoString(row.created_at),
    updatedAt: isoString(row.updated_at),
  };
}

function validateSavedEndpointSyntax(rawUrl: string, allowLocalhost: boolean): string {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 500) {
    throw new McpValidationError("MCP endpoint URL must be between 1 and 500 characters.");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new McpValidationError("Invalid MCP endpoint URL.");
  }
  if (parsed.username || parsed.password) {
    throw new McpSecurityError("MCP server URLs must not include embedded credentials.");
  }
  const proto = parsed.protocol.toLowerCase();
  if (proto !== "https:" && proto !== "http:") {
    throw new McpSecurityError("MCP endpoint URLs must use https:// or http://.");
  }
  const host = parsed.hostname.replace(/^\[(.*)\]$/, "$1").toLowerCase();
  if (!host || host === "metadata.google.internal" || host === "metadata" || host === "0.0.0.0" || host === "::") {
    throw new McpSecurityError(`Blocked restricted MCP host "${parsed.hostname}".`);
  }
  if (net.isIP(host)) {
    if (isAlwaysBlockedLinkLocalOrMetadataIp(host)) {
      throw new McpSecurityError(`Blocked link-local or metadata MCP IP "${host}".`);
    }
    if (isPrivateOrMetadataIp(host) && !allowLocalhost) {
      throw new McpSecurityError(`Blocked private/loopback MCP IP "${host}" (enable allowLocalhost to permit).`);
    }
  } else {
    const isLocalName =
      host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal");
    if (isLocalName && !allowLocalhost) {
      throw new McpSecurityError(`Blocked local MCP host "${parsed.hostname}" (enable allowLocalhost to permit).`);
    }
    if (proto !== "https:" && !allowLocalhost) {
      throw new McpSecurityError("Public MCP endpoints must use https://.");
    }
  }
  return parsed.toString();
}

function encryptRecordIfPresent(rec?: Record<string, string>): string | null {
  if (!rec) return null;
  const entries = Object.entries(rec).filter(([k, v]) => k.trim().length > 0 && v.length > 0);
  if (entries.length === 0) return null;
  return encryptVaultJson(Object.fromEntries(entries));
}

export async function listMcpServers(
  userId: string,
  sqlOverride?: SqlClient,
): Promise<McpServerConfig[]> {
  const sql = await resolveSql(sqlOverride);
  const rows = await sql.query<RawMcpServerRow>(
    `select * from ide_mcp_servers where user_id = $1 order by updated_at desc, created_at desc`,
    [userId],
  );
  return rows.map(toMcpServerConfig);
}

export async function getMcpServer(
  id: string,
  userId: string,
  sqlOverride?: SqlClient,
): Promise<McpServerConfig | null> {
  const cleanId = id.trim();
  if (!cleanId) return null;
  const sql = await resolveSql(sqlOverride);
  const rows = await sql.query<RawMcpServerRow>(
    `select * from ide_mcp_servers where id = $1 and user_id = $2 limit 1`,
    [cleanId, userId],
  );
  return rows[0] ? toMcpServerConfig(rows[0]) : null;
}

export async function getMcpServerWithSecrets(
  id: string,
  userId: string,
  sqlOverride?: SqlClient,
): Promise<{
  config: McpServerConfig;
  headers: Record<string, string>;
  env: Record<string, string>;
  target: McpServerTarget;
}> {
  const cleanId = id.trim();
  const sql = await resolveSql(sqlOverride);
  const rows = await sql.query<RawMcpServerRow>(
    `select * from ide_mcp_servers where id = $1 and user_id = $2 limit 1`,
    [cleanId, userId],
  );
  const row = rows[0];
  if (!row) {
    throw new McpNotFoundError();
  }
  const config = toMcpServerConfig(row);
  const headers = (row.encrypted_headers ? decryptVaultJson<Record<string, string>>(row.encrypted_headers) : null) ?? {};
  const env = (row.encrypted_env ? decryptVaultJson<Record<string, string>>(row.encrypted_env) : null) ?? {};

  const target: McpServerTarget = {
    id: config.id,
    userId: config.userId,
    name: config.name,
    transport: config.transport,
    command: config.command,
    args: config.args,
    url: config.url,
    allowLocalhost: config.allowLocalhost,
    headers,
    env,
    allowedTools: config.allowedTools,
    approvalPolicy: config.approvalPolicy,
  };
  target.configHash = computeMcpConfigHash(target);

  return { config, headers, env, target };
}

export async function createMcpServer(
  userId: string,
  rawInput: unknown,
  sqlOverride?: SqlClient,
): Promise<McpServerConfig> {
  const parsed = CreateMcpServerInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new McpValidationError(parsed.error.issues[0]?.message || "Invalid MCP server configuration.");
  }
  const input = parsed.data;

  let command: string | null = null;
  let args: string[] = [];
  let url: string | null = null;

  if (input.transport === "stdio") {
    const validated = validateStdioCommand(input.command ?? "", input.args ?? []);
    command = validated.command;
    args = validated.args;
  } else {
    url = validateSavedEndpointSyntax(input.url ?? "", Boolean(input.allowLocalhost));
  }

  const encryptedHeaders = encryptRecordIfPresent(input.headers);
  const encryptedEnv = encryptRecordIfPresent(input.env);
  const id = `mcp_${randomUUID()}`;
  const sql = await resolveSql(sqlOverride);

  const rows = await sql.query<RawMcpServerRow>(
    `insert into ide_mcp_servers (
       id, user_id, name, transport, command, args_json, url, allow_localhost,
       encrypted_headers, encrypted_env, enabled, allowed_tools_json, approval_policy,
       last_status, last_error
     ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'disconnected', null)
     returning *`,
    [
      id,
      userId,
      input.name,
      input.transport,
      command,
      JSON.stringify(args),
      url,
      Boolean(input.allowLocalhost),
      encryptedHeaders,
      encryptedEnv,
      Boolean(input.enabled),
      JSON.stringify(input.allowedTools.length ? input.allowedTools : ["*"]),
      input.approvalPolicy,
    ],
  );
  return toMcpServerConfig(rows[0]);
}

export async function updateMcpServer(
  id: string,
  userId: string,
  rawInput: unknown,
  sqlOverride?: SqlClient,
): Promise<McpServerConfig> {
  const parsed = UpdateMcpServerInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new McpValidationError(parsed.error.issues[0]?.message || "Invalid MCP server update.");
  }
  const patch = parsed.data;
  const sql = await resolveSql(sqlOverride);

  const existingRows = await sql.query<RawMcpServerRow>(
    `select * from ide_mcp_servers where id = $1 and user_id = $2 limit 1`,
    [id.trim(), userId],
  );
  const existing = existingRows[0];
  if (!existing) {
    throw new McpNotFoundError();
  }

  const nextTransport = (patch.transport ?? existing.transport) as McpTransport;
  const nextAllowLocalhost = patch.allowLocalhost ?? Boolean(existing.allow_localhost);
  let nextCommand = patch.command !== undefined ? patch.command : existing.command;
  let nextArgs = patch.args !== undefined ? patch.args : parseJsonStringArray(existing.args_json, []);
  let nextUrl = patch.url !== undefined ? patch.url : existing.url;

  if (nextTransport === "stdio") {
    const validated = validateStdioCommand(nextCommand ?? "", nextArgs);
    nextCommand = validated.command;
    nextArgs = validated.args;
    nextUrl = null;
  } else {
    nextUrl = validateSavedEndpointSyntax(nextUrl ?? "", nextAllowLocalhost);
    nextCommand = null;
    nextArgs = [];
  }

  const nextEncryptedHeaders = patch.clearHeaders
    ? null
    : patch.headers !== undefined
      ? encryptRecordIfPresent(patch.headers)
      : existing.encrypted_headers;

  const nextEncryptedEnv = patch.clearEnv
    ? null
    : patch.env !== undefined
      ? encryptRecordIfPresent(patch.env)
      : existing.encrypted_env;

  const nextName = patch.name ?? existing.name;
  const nextEnabled = patch.enabled ?? Boolean(existing.enabled);
  const nextAllowedTools =
    patch.allowedTools !== undefined
      ? patch.allowedTools.length
        ? patch.allowedTools
        : ["*"]
      : parseJsonStringArray(existing.allowed_tools_json, ["*"]);
  const nextApprovalPolicy = (patch.approvalPolicy ?? existing.approval_policy) as McpApprovalPolicy;

  const updatedRows = await sql.query<RawMcpServerRow>(
    `update ide_mcp_servers
     set name = $3,
         transport = $4,
         command = $5,
         args_json = $6,
         url = $7,
         allow_localhost = $8,
         encrypted_headers = $9,
         encrypted_env = $10,
         enabled = $11,
         allowed_tools_json = $12,
         approval_policy = $13,
         updated_at = now()
     where id = $1 and user_id = $2
     returning *`,
    [
      existing.id,
      userId,
      nextName,
      nextTransport,
      nextCommand,
      JSON.stringify(nextArgs),
      nextUrl,
      nextAllowLocalhost,
      nextEncryptedHeaders,
      nextEncryptedEnv,
      nextEnabled,
      JSON.stringify(nextAllowedTools),
      nextApprovalPolicy,
    ],
  );

  // Evict pooled stdio process whenever server config changes or server is disabled
  evictMcpStdioProcessesForServer(userId, existing.id);

  return toMcpServerConfig(updatedRows[0]);
}

export async function deleteMcpServer(
  id: string,
  userId: string,
  sqlOverride?: SqlClient,
): Promise<{ ok: true; id: string }> {
  const cleanId = id.trim();
  const sql = await resolveSql(sqlOverride);
  const deleted = await sql.query<{ id: string }>(
    `delete from ide_mcp_servers where id = $1 and user_id = $2 returning id`,
    [cleanId, userId],
  );
  evictMcpStdioProcessesForServer(userId, cleanId);
  if (deleted.length === 0) {
    throw new McpNotFoundError();
  }
  return { ok: true, id: cleanId };
}

export async function updateMcpServerStatus(
  id: string,
  userId: string,
  status: string,
  error?: string | null,
  sqlOverride?: SqlClient,
): Promise<void> {
  const sql = await resolveSql(sqlOverride);
  const cleanError = error ? redactSecrets(error).slice(0, 1000) : null;
  await sql.query(
    `update ide_mcp_servers
     set last_status = $3,
         last_error = $4,
         updated_at = now()
     where id = $1 and user_id = $2`,
    [id.trim(), userId, status.slice(0, 60), cleanError],
  );
}
