import { randomUUID } from "node:crypto";
import { z } from "zod";
import { RoutingModeSchema, type RoutingMode } from "../model-gateway/types.ts";
import { ensureProjectUserProfile, type SqlClient } from "../projects/projects.server.ts";
import { SPECIALIZED_AGENT_IDS } from "./types.ts";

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
  systemPrompt: z.string().trim().min(20, "System prompt must be at least 20 characters.").max(6000),
  routingMode: RoutingModeSchema.optional().default("smart"),
  modelId: z.string().trim().max(120).optional().nullable(),
  memoryScopes: z.array(z.string().trim().min(1).max(40)).max(8).optional().default(["project_full"]),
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

export interface CustomAgentToolPermissionRecord {
  toolName: string;
  allowed: boolean;
  requiresApproval: boolean;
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
  toolPermissions: CustomAgentToolPermissionRecord[];
  createdAt: string;
  updatedAt: string;
}

async function resolveSql(sqlOverride?: SqlClient): Promise<SqlClient> {
  if (sqlOverride) return sqlOverride;
  const { getSql } = await import("@/lib/db");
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

const BUILTIN_SET = new Set<string>(SPECIALIZED_AGENT_IDS);

export async function listCustomAgentsForUser(
  userId: string,
  sqlOverride?: SqlClient,
): Promise<CustomAgentRecord[]> {
  const sql = await resolveSql(sqlOverride);
  const rows = await sql.query<{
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
    created_at: unknown;
    updated_at: unknown;
  }>(
    `select a.id, a.owner_id, a.slug, a.name, a.role, a.description, a.enabled, a.active_version,
            v.system_prompt, v.routing_mode, v.model_id, v.memory_scope, a.created_at, a.updated_at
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

  return rows.map((r) => ({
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
    toolPermissions: permMap.get(r.id) ?? [],
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
  }));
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

  await sql.query(
    `insert into ide_agents (id, owner_id, slug, name, role, description, is_builtin, enabled, active_version)
     values ($1, $2, $3, $4, $5, $6, false, true, 1)`,
    [agentId, user.id, data.slug, data.name, data.role, data.description],
  );

  await sql.query(
    `insert into ide_agent_versions (id, agent_id, version, system_prompt, routing_mode, model_id, memory_scope)
     values ($1, $2, 1, $3, $4, $5, $6::jsonb)`,
    [
      versionId,
      agentId,
      data.systemPrompt,
      data.routingMode,
      data.modelId ?? null,
      JSON.stringify(data.memoryScopes),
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
    active_version: number;
    system_prompt: string;
    routing_mode: RoutingMode;
    model_id: string | null;
    memory_scope: unknown;
  }>(
    `select a.id, a.owner_id, a.name, a.role, a.description, a.active_version,
            v.system_prompt, v.routing_mode, v.model_id, v.memory_scope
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

  await sql.query(
    `insert into ide_agent_versions (id, agent_id, version, system_prompt, routing_mode, model_id, memory_scope)
     values ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
    [`cagv_${randomUUID()}`, row.id, nextVersion, nextPrompt, nextMode, nextModel, JSON.stringify(nextScopes)],
  );

  await sql.query(
    `update ide_agents
     set name = $1, role = $2, description = $3, active_version = $4, updated_at = now()
     where id = $5`,
    [patch.name ?? row.name, patch.role ?? row.role, patch.description ?? row.description, nextVersion, row.id],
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
