import { randomUUID } from "node:crypto";
import { z } from "zod";
import { RoutingModeSchema, type RoutingMode } from "../model-gateway/types.ts";
import { ensureProjectUserProfile, type SqlClient } from "../projects/projects.server.ts";
import {
  AgentCapabilityPermissionsSchema,
  DEFAULT_AGENT_CAPABILITY_PERMISSIONS,
  SPECIALIZED_AGENT_IDS,
  type AgentCapabilityPermissions,
  type CustomAgentRecord,
  type CustomAgentToolPermissionRecord,
  type CustomAgentVersionRecord,
} from "./types.ts";

export type { CustomAgentRecord, CustomAgentToolPermissionRecord, CustomAgentVersionRecord };

export class CustomAgentForbiddenError extends Error {
  readonly status = 403;
  constructor(message = "Forbidden: you do not own this custom agent.") {
    super(message);
    this.name = "CustomAgentForbiddenError";
  }
}

export class CustomAgentNotFoundError extends Error {
  readonly status = 404;
  constructor(message = "Custom agent not found.") {
    super(message);
    this.name = "CustomAgentNotFoundError";
  }
}

export class CustomAgentValidationError extends Error {
  readonly status = 400;
  constructor(message: string) {
    super(message);
    this.name = "CustomAgentValidationError";
  }
}

export const CustomAgentInputSchema = z.object({
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9-]{1,46}[a-z0-9]$/, "Slug must be 3-48 lowercase letters, numbers, or hyphens."),
  name: z.string().trim().min(2).max(60),
  role: z.string().trim().min(2).max(80),
  description: z.string().trim().max(400).optional().default(""),
  enabled: z.boolean().optional().default(true),
  systemPrompt: z.string().trim().min(20, "System prompt must be at least 20 characters.").max(12000),
  routingMode: RoutingModeSchema.optional().default("smart"),
  modelId: z.string().trim().max(120).optional().nullable(),
  memoryScopes: z.array(z.string().trim().min(1).max(40)).max(8).optional().default(["project_full"]),
  agentsRules: z.string().max(16000).optional().default(""),
  skillSlugs: z.array(z.string().trim().min(1).max(120)).max(32).optional().default([]),
  mcpServerIds: z.array(z.string().trim().min(1).max(120)).max(32).optional().default([]),
  capabilityPermissions: AgentCapabilityPermissionsSchema.optional().default(
    DEFAULT_AGENT_CAPABILITY_PERMISSIONS,
  ),
  temperature: z.number().min(0).max(2).optional().default(0.3),
  maxTokens: z.number().int().min(128).max(65536).optional().default(2400),
  toolPermissions: z
    .array(
      z.object({
        toolName: z.string().trim().min(1).max(64),
        allowed: z.boolean().default(true),
        requiresApproval: z.boolean().default(true),
      }),
    )
    .max(20)
    .optional()
    .default([]),
});

export const UpdateCustomAgentInputSchema = CustomAgentInputSchema.partial().extend({
  id: z.string().trim().min(1),
});

export const RollbackCustomAgentInputSchema = z.object({
  action: z.literal("rollback"),
  agentId: z.string().trim().min(1),
  version: z.number().int().min(1),
});

async function resolveSql(sqlOverride?: SqlClient): Promise<SqlClient> {
  if (sqlOverride) return sqlOverride;
  const { getSql } = await import("../../lib/db.ts");
  return getSql();
}

function iso(v: unknown): string {
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "string" && v) return v;
  return new Date().toISOString();
}

function parseJsonStringArray(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.filter((x): x is string => typeof x === "string");
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw) as unknown;
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
    } catch {
      return [];
    }
  }
  return [];
}

function parseCapabilityPermissions(raw: unknown): AgentCapabilityPermissions {
  let obj: unknown = raw;
  if (typeof raw === "string") {
    try {
      obj = JSON.parse(raw);
    } catch {
      obj = null;
    }
  }
  const parsed = AgentCapabilityPermissionsSchema.safeParse(obj ?? {});
  return parsed.success ? parsed.data : { ...DEFAULT_AGENT_CAPABILITY_PERMISSIONS };
}

function uniqueStrings(items: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const clean = item.trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

const BUILTIN_SET = new Set<string>(SPECIALIZED_AGENT_IDS);

interface CustomAgentJoinedRow {
  id: string;
  owner_id: string;
  slug: string;
  name: string;
  role: string;
  description: string;
  enabled: boolean;
  active_version: number;
  system_prompt: string;
  routing_mode: RoutingMode;
  model_id: string | null;
  memory_scope: unknown;
  agents_rules: string | null;
  skill_slugs_json: unknown;
  mcp_server_ids_json: unknown;
  capability_permissions_json: unknown;
  temperature: number | string | null;
  max_tokens: number | string | null;
  created_at: unknown;
  updated_at: unknown;
}

function mapAgentRow(
  r: CustomAgentJoinedRow,
  toolPermissions: CustomAgentToolPermissionRecord[],
): CustomAgentRecord {
  const temp = Number(r.temperature);
  const maxTok = Number(r.max_tokens);
  return {
    id: r.id,
    ownerId: r.owner_id,
    slug: r.slug,
    name: r.name,
    role: r.role,
    description: r.description,
    enabled: Boolean(r.enabled),
    activeVersion: Number(r.active_version) || 1,
    systemPrompt: r.system_prompt,
    routingMode: r.routing_mode,
    modelId: r.model_id,
    memoryScopes: parseJsonStringArray(r.memory_scope),
    agentsRules: typeof r.agents_rules === "string" ? r.agents_rules : "",
    skillSlugs: parseJsonStringArray(r.skill_slugs_json),
    mcpServerIds: parseJsonStringArray(r.mcp_server_ids_json),
    capabilityPermissions: parseCapabilityPermissions(r.capability_permissions_json),
    temperature: Number.isFinite(temp) ? temp : 0.3,
    maxTokens: Number.isFinite(maxTok) && maxTok >= 128 ? Math.round(maxTok) : 2400,
    toolPermissions,
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
  };
}

export async function listCustomAgentsForUser(
  userId: string,
  sqlOverride?: SqlClient,
): Promise<CustomAgentRecord[]> {
  const sql = await resolveSql(sqlOverride);
  const rows = await sql.query<CustomAgentJoinedRow>(
    `select a.id, a.owner_id, a.slug, a.name, a.role, a.description, a.enabled, a.active_version,
            v.system_prompt, v.routing_mode, v.model_id, v.memory_scope,
            coalesce(nullif(v.agents_rules, ''), a.agents_rules) as agents_rules,
            v.skill_slugs_json, v.mcp_server_ids_json, a.capability_permissions_json,
            v.temperature, v.max_tokens, a.created_at, a.updated_at
     from ide_agents a
     inner join ide_agent_versions v on v.agent_id = a.id and v.version = a.active_version
     where a.owner_id = $1 and a.is_builtin = false
     order by a.updated_at desc`,
    [userId],
  );

  const permRows =
    rows.length > 0
      ? await sql.query<{
          agent_id: string;
          tool_name: string;
          allowed: boolean;
          requires_approval: boolean;
        }>(
          `select p.agent_id, p.tool_name, p.allowed, p.requires_approval
           from ide_agent_tool_permissions p
           inner join ide_agents a on a.id = p.agent_id
           where a.owner_id = $1`,
          [userId],
        )
      : [];

  const permMap = new Map<string, CustomAgentToolPermissionRecord[]>();
  for (const p of permRows) {
    const arr = permMap.get(p.agent_id) ?? [];
    arr.push({
      toolName: p.tool_name,
      allowed: Boolean(p.allowed),
      requiresApproval: Boolean(p.requires_approval),
    });
    permMap.set(p.agent_id, arr);
  }

  return rows.map((r) => mapAgentRow(r, permMap.get(r.id) ?? []));
}

export async function getCustomAgentForUser(
  userId: string,
  agentId: string,
  sqlOverride?: SqlClient,
): Promise<CustomAgentRecord> {
  const sql = await resolveSql(sqlOverride);
  const ownerCheck = await sql.query<{ id: string; owner_id: string | null }>(
    "select id, owner_id from ide_agents where id = $1 and is_builtin = false limit 1",
    [agentId],
  );
  const check = ownerCheck[0];
  if (!check) throw new CustomAgentNotFoundError();
  if (check.owner_id !== userId) throw new CustomAgentForbiddenError();

  const all = await listCustomAgentsForUser(userId, sql);
  const found = all.find((a) => a.id === agentId);
  if (!found) throw new CustomAgentNotFoundError();
  return found;
}

export async function listCustomAgentVersions(
  userId: string,
  agentId: string,
  sqlOverride?: SqlClient,
): Promise<CustomAgentVersionRecord[]> {
  const sql = await resolveSql(sqlOverride);
  const ownerRows = await sql.query<{ id: string; owner_id: string | null }>(
    "select id, owner_id from ide_agents where id = $1 and is_builtin = false limit 1",
    [agentId],
  );
  const owner = ownerRows[0];
  if (!owner) throw new CustomAgentNotFoundError();
  if (owner.owner_id !== userId) throw new CustomAgentForbiddenError();

  const rows = await sql.query<{
    id: string;
    agent_id: string;
    version: number;
    system_prompt: string;
    routing_mode: RoutingMode;
    model_id: string | null;
    memory_scope: unknown;
    temperature: number | string | null;
    max_tokens: number | string | null;
    agents_rules: string | null;
    skill_slugs_json: unknown;
    mcp_server_ids_json: unknown;
    created_at: unknown;
  }>(
    `select id, agent_id, version, system_prompt, routing_mode, model_id, memory_scope,
            temperature, max_tokens, agents_rules, skill_slugs_json, mcp_server_ids_json, created_at
     from ide_agent_versions
     where agent_id = $1
     order by version desc`,
    [agentId],
  );

  return rows.map((r) => {
    const temp = Number(r.temperature);
    const maxTok = Number(r.max_tokens);
    return {
      id: r.id,
      agentId: r.agent_id,
      version: Number(r.version) || 1,
      systemPrompt: r.system_prompt,
      routingMode: r.routing_mode,
      modelId: r.model_id,
      memoryScopes: parseJsonStringArray(r.memory_scope),
      temperature: Number.isFinite(temp) ? temp : 0.3,
      maxTokens: Number.isFinite(maxTok) && maxTok >= 128 ? Math.round(maxTok) : 2400,
      agentsRules: typeof r.agents_rules === "string" ? r.agents_rules : "",
      skillSlugs: parseJsonStringArray(r.skill_slugs_json),
      mcpServerIds: parseJsonStringArray(r.mcp_server_ids_json),
      createdAt: iso(r.created_at),
    };
  });
}

export async function createCustomAgentForUser(
  user: { id: string; email?: string | null; name?: string | null },
  rawInput: unknown,
  sqlOverride?: SqlClient,
): Promise<CustomAgentRecord> {
  const parsed = CustomAgentInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new CustomAgentValidationError(parsed.error.issues[0]?.message || "Invalid custom agent specification.");
  }
  const data = parsed.data;
  if (BUILTIN_SET.has(data.slug)) {
    throw new CustomAgentValidationError(`Slug "${data.slug}" is reserved for a built-in specialized agent.`);
  }

  const sql = await resolveSql(sqlOverride);
  await ensureProjectUserProfile(sql, user);

  const dup = await sql.query<{ id: string }>(
    "select id from ide_agents where owner_id = $1 and slug = $2 limit 1",
    [user.id, data.slug],
  );
  if (dup.length > 0) {
    throw new CustomAgentValidationError(`Custom agent slug "${data.slug}" already exists.`);
  }

  const agentId = `cagent_${randomUUID()}`;
  const versionId = `cagv_${randomUUID()}`;
  const cleanSkills = uniqueStrings(data.skillSlugs);
  const cleanMcps = uniqueStrings(data.mcpServerIds);
  const skillsJson = JSON.stringify(cleanSkills);
  const mcpsJson = JSON.stringify(cleanMcps);
  const capsJson = JSON.stringify(data.capabilityPermissions);

  await sql.query(
    `insert into ide_agents (
       id, owner_id, slug, name, role, description, is_builtin, enabled, active_version,
       agents_rules, skill_slugs_json, mcp_server_ids_json, capability_permissions_json
     ) values ($1, $2, $3, $4, $5, $6, false, $7, 1, $8, $9, $10, $11)`,
    [
      agentId,
      user.id,
      data.slug,
      data.name,
      data.role,
      data.description,
      data.enabled,
      data.agentsRules,
      skillsJson,
      mcpsJson,
      capsJson,
    ],
  );

  await sql.query(
    `insert into ide_agent_versions (
       id, agent_id, version, system_prompt, routing_mode, model_id, memory_scope,
       temperature, max_tokens, agents_rules, skill_slugs_json, mcp_server_ids_json
     ) values ($1, $2, 1, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11)`,
    [
      versionId,
      agentId,
      data.systemPrompt,
      data.routingMode,
      data.modelId ?? null,
      JSON.stringify(data.memoryScopes),
      data.temperature,
      data.maxTokens,
      data.agentsRules,
      skillsJson,
      mcpsJson,
    ],
  );

  for (const tp of data.toolPermissions) {
    await sql.query(
      `insert into ide_agent_tool_permissions (agent_id, tool_name, allowed, requires_approval)
       values ($1, $2, $3, $4)`,
      [agentId, tp.toolName, tp.allowed, tp.requiresApproval],
    );
  }

  const created = await listCustomAgentsForUser(user.id, sql);
  const found = created.find((a) => a.id === agentId);
  if (!found) throw new Error("Failed to read created custom agent.");
  return found;
}

export async function updateCustomAgentForUser(
  userId: string,
  rawInput: unknown,
  sqlOverride?: SqlClient,
): Promise<CustomAgentRecord> {
  const parsed = UpdateCustomAgentInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new CustomAgentValidationError(parsed.error.issues[0]?.message || "Invalid custom agent update.");
  }
  const patch = parsed.data;
  const sql = await resolveSql(sqlOverride);

  const existing = await sql.query<{
    id: string;
    owner_id: string | null;
    name: string;
    role: string;
    description: string;
    enabled: boolean;
    active_version: number;
    system_prompt: string;
    routing_mode: RoutingMode;
    model_id: string | null;
    memory_scope: unknown;
    agents_rules: string | null;
    skill_slugs_json: unknown;
    mcp_server_ids_json: unknown;
    capability_permissions_json: unknown;
    temperature: number | string | null;
    max_tokens: number | string | null;
  }>(
    `select a.id, a.owner_id, a.name, a.role, a.description, a.enabled, a.active_version,
            v.system_prompt, v.routing_mode, v.model_id, v.memory_scope,
            coalesce(nullif(v.agents_rules, ''), a.agents_rules) as agents_rules,
            v.skill_slugs_json, v.mcp_server_ids_json, a.capability_permissions_json,
            v.temperature, v.max_tokens
     from ide_agents a
     inner join ide_agent_versions v on v.agent_id = a.id and v.version = a.active_version
     where a.id = $1 and a.is_builtin = false`,
    [patch.id],
  );
  const row = existing[0];
  if (!row) throw new CustomAgentNotFoundError();
  if (row.owner_id !== userId) throw new CustomAgentForbiddenError();

  const nextVersion = Number(row.active_version) + 1;
  const nextPrompt = patch.systemPrompt ?? row.system_prompt;
  const nextMode = patch.routingMode ?? row.routing_mode;
  const nextModel = patch.modelId !== undefined ? patch.modelId : row.model_id;
  const nextScopes = patch.memoryScopes ?? parseJsonStringArray(row.memory_scope);
  const nextRules = patch.agentsRules !== undefined ? patch.agentsRules : (row.agents_rules ?? "");
  const nextSkills =
    patch.skillSlugs !== undefined ? uniqueStrings(patch.skillSlugs) : parseJsonStringArray(row.skill_slugs_json);
  const nextMcps =
    patch.mcpServerIds !== undefined
      ? uniqueStrings(patch.mcpServerIds)
      : parseJsonStringArray(row.mcp_server_ids_json);
  const nextCapabilities =
    patch.capabilityPermissions ?? parseCapabilityPermissions(row.capability_permissions_json);
  const currentTemp = Number(row.temperature);
  const nextTemperature =
    patch.temperature !== undefined ? patch.temperature : Number.isFinite(currentTemp) ? currentTemp : 0.3;
  const currentMaxTok = Number(row.max_tokens);
  const nextMaxTokens =
    patch.maxTokens !== undefined
      ? patch.maxTokens
      : Number.isFinite(currentMaxTok) && currentMaxTok >= 128
        ? Math.round(currentMaxTok)
        : 2400;
  const nextEnabled = patch.enabled !== undefined ? patch.enabled : Boolean(row.enabled);

  const skillsJson = JSON.stringify(nextSkills);
  const mcpsJson = JSON.stringify(nextMcps);
  const capsJson = JSON.stringify(nextCapabilities);

  await sql.query(
    `insert into ide_agent_versions (
       id, agent_id, version, system_prompt, routing_mode, model_id, memory_scope,
       temperature, max_tokens, agents_rules, skill_slugs_json, mcp_server_ids_json
     ) values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11, $12)`,
    [
      `cagv_${randomUUID()}`,
      row.id,
      nextVersion,
      nextPrompt,
      nextMode,
      nextModel,
      JSON.stringify(nextScopes),
      nextTemperature,
      nextMaxTokens,
      nextRules,
      skillsJson,
      mcpsJson,
    ],
  );

  await sql.query(
    `update ide_agents
     set name = $1,
         role = $2,
         description = $3,
         enabled = $4,
         active_version = $5,
         agents_rules = $6,
         skill_slugs_json = $7,
         mcp_server_ids_json = $8,
         capability_permissions_json = $9,
         updated_at = now()
     where id = $10`,
    [
      patch.name ?? row.name,
      patch.role ?? row.role,
      patch.description ?? row.description,
      nextEnabled,
      nextVersion,
      nextRules,
      skillsJson,
      mcpsJson,
      capsJson,
      row.id,
    ],
  );

  if (patch.toolPermissions) {
    await sql.query("delete from ide_agent_tool_permissions where agent_id = $1", [row.id]);
    for (const tp of patch.toolPermissions) {
      await sql.query(
        `insert into ide_agent_tool_permissions (agent_id, tool_name, allowed, requires_approval)
         values ($1, $2, $3, $4)`,
        [row.id, tp.toolName, tp.allowed, tp.requiresApproval],
      );
    }
  }

  const all = await listCustomAgentsForUser(userId, sql);
  const updated = all.find((a) => a.id === row.id);
  if (!updated) throw new CustomAgentNotFoundError();
  return updated;
}

export async function rollbackCustomAgentVersion(
  userId: string,
  agentId: string,
  targetVersion: number,
  sqlOverride?: SqlClient,
): Promise<CustomAgentRecord> {
  if (!Number.isInteger(targetVersion) || targetVersion < 1) {
    throw new CustomAgentValidationError("Target version must be a positive integer.");
  }

  const sql = await resolveSql(sqlOverride);
  const agentRows = await sql.query<{
    id: string;
    owner_id: string | null;
    active_version: number;
  }>("select id, owner_id, active_version from ide_agents where id = $1 and is_builtin = false limit 1", [agentId]);

  const agent = agentRows[0];
  if (!agent) throw new CustomAgentNotFoundError();
  if (agent.owner_id !== userId) throw new CustomAgentForbiddenError();

  const versionRows = await sql.query<{
    system_prompt: string;
    routing_mode: RoutingMode;
    model_id: string | null;
    memory_scope: unknown;
    temperature: number | string | null;
    max_tokens: number | string | null;
    agents_rules: string | null;
    skill_slugs_json: unknown;
    mcp_server_ids_json: unknown;
  }>(
    `select system_prompt, routing_mode, model_id, memory_scope, temperature, max_tokens,
            agents_rules, skill_slugs_json, mcp_server_ids_json
     from ide_agent_versions
     where agent_id = $1 and version = $2
     limit 1`,
    [agentId, targetVersion],
  );
  const snap = versionRows[0];
  if (!snap) {
    throw new CustomAgentNotFoundError(`Version v${targetVersion} was not found for agent.`);
  }

  const nextVersion = Number(agent.active_version) + 1;
  const memoryJson = JSON.stringify(parseJsonStringArray(snap.memory_scope));
  const skillsJson = JSON.stringify(parseJsonStringArray(snap.skill_slugs_json));
  const mcpsJson = JSON.stringify(parseJsonStringArray(snap.mcp_server_ids_json));
  const rules = typeof snap.agents_rules === "string" ? snap.agents_rules : "";
  const temp = Number(snap.temperature);
  const temperature = Number.isFinite(temp) ? temp : 0.3;
  const maxTok = Number(snap.max_tokens);
  const maxTokens = Number.isFinite(maxTok) && maxTok >= 128 ? Math.round(maxTok) : 2400;

  await sql.query(
    `insert into ide_agent_versions (
       id, agent_id, version, system_prompt, routing_mode, model_id, memory_scope,
       temperature, max_tokens, agents_rules, skill_slugs_json, mcp_server_ids_json
     ) values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11, $12)`,
    [
      `cagv_${randomUUID()}`,
      agentId,
      nextVersion,
      snap.system_prompt,
      snap.routing_mode,
      snap.model_id,
      memoryJson,
      temperature,
      maxTokens,
      rules,
      skillsJson,
      mcpsJson,
    ],
  );

  await sql.query(
    `update ide_agents
     set active_version = $1,
         agents_rules = $2,
         skill_slugs_json = $3,
         mcp_server_ids_json = $4,
         updated_at = now()
     where id = $5`,
    [nextVersion, rules, skillsJson, mcpsJson, agentId],
  );

  return getCustomAgentForUser(userId, agentId, sql);
}

export async function deleteCustomAgentForUser(
  userId: string,
  agentId: string,
  sqlOverride?: SqlClient,
): Promise<void> {
  const sql = await resolveSql(sqlOverride);
  const rows = await sql.query<{ id: string; owner_id: string | null }>(
    "select id, owner_id from ide_agents where id = $1 and is_builtin = false",
    [agentId],
  );
  const row = rows[0];
  if (!row) throw new CustomAgentNotFoundError();
  if (row.owner_id !== userId) throw new CustomAgentForbiddenError();
  await sql.query("delete from ide_agents where id = $1", [agentId]);
}
