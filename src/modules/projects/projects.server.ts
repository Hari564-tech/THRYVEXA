import { randomUUID } from "node:crypto";
import { z } from "zod";

export interface SqlClient {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
}

export class ProjectValidationError extends Error {
  readonly status = 400;
  constructor(message: string) {
    super(message);
    this.name = "ProjectValidationError";
  }
}

export class ProjectNotFoundError extends Error {
  readonly status = 404;
  constructor(message = "Project not found.") {
    super(message);
    this.name = "ProjectNotFoundError";
  }
}

export class ProjectForbiddenError extends Error {
  readonly status = 403;
  constructor(message = "Forbidden: you do not have access to this project.") {
    super(message);
    this.name = "ProjectForbiddenError";
  }
}

export const CreateProjectInputSchema = z.object({
  name: z.string().trim().min(1, "Project name is required.").max(80),
  description: z.string().trim().max(1000).optional().default(""),
  defaultBranch: z.string().trim().min(1).max(80).optional().default("main"),
  workspacePath: z.string().trim().max(260).optional().nullable(),
  techStack: z.array(z.string().trim().min(1).max(40)).max(20).optional().default([]),
});

export const UpdateProjectInputSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  description: z.string().trim().max(1000).optional(),
  defaultBranch: z.string().trim().min(1).max(80).optional(),
  techStack: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
});

export interface IdeProjectRecord {
  id: string;
  ownerId: string;
  name: string;
  description: string;
  workspacePath: string | null;
  defaultBranch: string;
  techStack: string[];
  role: "owner" | "editor" | "viewer";
  createdAt: string;
  updatedAt: string;
}

interface RawProjectRow {
  id: string;
  owner_id: string;
  name: string;
  description: string;
  workspace_path: string | null;
  default_branch: string;
  tech_stack: unknown;
  member_role?: string | null;
  created_at: unknown;
  updated_at: unknown;
}

function isoString(v: unknown): string {
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "string" && v) return v;
  return new Date().toISOString();
}

function parseStack(v: unknown): string[] {
  if (Array.isArray(v)) return v.filter((item): item is string => typeof item === "string");
  if (typeof v === "string") {
    try {
      const parsed = JSON.parse(v) as unknown;
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
    } catch {
      return [];
    }
  }
  return [];
}

function toProjectRecord(row: RawProjectRow, callerUserId: string): IdeProjectRecord {
  const role =
    row.owner_id === callerUserId
      ? "owner"
      : row.member_role === "editor" || row.member_role === "owner" || row.member_role === "viewer"
        ? row.member_role
        : "viewer";

  return {
    id: row.id,
    ownerId: row.owner_id,
    name: row.name,
    description: row.description,
    workspacePath: row.workspace_path,
    defaultBranch: row.default_branch,
    techStack: parseStack(row.tech_stack),
    role,
    createdAt: isoString(row.created_at),
    updatedAt: isoString(row.updated_at),
  };
}

async function resolveSql(sqlOverride?: SqlClient): Promise<SqlClient> {
  if (sqlOverride) return sqlOverride;
  const { getSql } = await import("@/lib/db");
  return getSql();
}

export async function ensureProjectUserProfile(
  sql: SqlClient,
  user: { id: string; email?: string | null; name?: string | null },
): Promise<void> {
  const displayName = (user.name ?? "").trim() || user.email?.split("@")[0] || "Developer";
  await sql.query(
    `insert into ide_user_profiles (id, email, display_name)
     values ($1, $2, $3)
     on conflict (id) do update set
       email = coalesce(excluded.email, ide_user_profiles.email),
       display_name = coalesce(nullif(excluded.display_name, ''), ide_user_profiles.display_name),
       updated_at = now()`,
    [user.id, user.email ?? null, displayName],
  );
  await sql.query(
    `insert into ide_user_settings (user_id)
     values ($1)
     on conflict (user_id) do nothing`,
    [user.id],
  );
}

export async function listProjectsForUser(
  userId: string,
  sqlOverride?: SqlClient,
): Promise<IdeProjectRecord[]> {
  const sql = await resolveSql(sqlOverride);
  const rows = await sql.query<RawProjectRow>(
    `select p.id, p.owner_id, p.name, p.description, p.workspace_path, p.default_branch, p.tech_stack,
            m.role as member_role, p.created_at, p.updated_at
     from ide_projects p
     left join ide_project_members m on m.project_id = p.id and m.user_id = $1
     where p.archived_at is null and (p.owner_id = $1 or m.user_id = $1)
     order by p.updated_at desc`,
    [userId],
  );
  return rows.map((row) => toProjectRecord(row, userId));
}

export async function createProjectForUser(
  user: { id: string; email?: string | null; name?: string | null },
  rawInput: unknown,
  sqlOverride?: SqlClient,
): Promise<IdeProjectRecord> {
  const parsed = CreateProjectInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new ProjectValidationError(parsed.error.issues[0]?.message || "Invalid project input.");
  }

  const sql = await resolveSql(sqlOverride);
  await ensureProjectUserProfile(sql, user);

  const id = `proj_${randomUUID()}`;
  const data = parsed.data;
  const rows = await sql.query<RawProjectRow>(
    `insert into ide_projects (id, owner_id, name, description, workspace_path, default_branch, tech_stack)
     values ($1, $2, $3, $4, $5, $6, $7::jsonb)
     returning id, owner_id, name, description, workspace_path, default_branch, tech_stack, created_at, updated_at`,
    [
      id,
      user.id,
      data.name,
      data.description,
      data.workspacePath ?? null,
      data.defaultBranch,
      JSON.stringify(data.techStack),
    ],
  );

  await sql.query(
    `insert into ide_project_members (project_id, user_id, role)
     values ($1, $2, 'owner')
     on conflict (project_id, user_id) do nothing`,
    [id, user.id],
  );

  return toProjectRecord(rows[0], user.id);
}

export async function getProjectForUser(
  userId: string,
  projectId: string,
  sqlOverride?: SqlClient,
): Promise<IdeProjectRecord> {
  const sql = await resolveSql(sqlOverride);
  const rows = await sql.query<RawProjectRow>(
    `select p.id, p.owner_id, p.name, p.description, p.workspace_path, p.default_branch, p.tech_stack,
            m.role as member_role, p.created_at, p.updated_at
     from ide_projects p
     left join ide_project_members m on m.project_id = p.id and m.user_id = $2
     where p.id = $1 and p.archived_at is null`,
    [projectId, userId],
  );
  const row = rows[0];
  if (!row) throw new ProjectNotFoundError();
  if (row.owner_id !== userId && !row.member_role) {
    throw new ProjectForbiddenError();
  }
  return toProjectRecord(row, userId);
}

export async function updateProjectForUser(
  userId: string,
  projectId: string,
  rawPatch: unknown,
  sqlOverride?: SqlClient,
): Promise<IdeProjectRecord> {
  const parsed = UpdateProjectInputSchema.safeParse(rawPatch);
  if (!parsed.success) {
    throw new ProjectValidationError(parsed.error.issues[0]?.message || "Invalid project update.");
  }

  const current = await getProjectForUser(userId, projectId, sqlOverride);
  if (current.role !== "owner" && current.role !== "editor") {
    throw new ProjectForbiddenError("Only project owners and editors can update project metadata.");
  }

  const patch = parsed.data;
  const sql = await resolveSql(sqlOverride);
  const rows = await sql.query<RawProjectRow>(
    `update ide_projects
     set name = $2,
         description = $3,
         default_branch = $4,
         tech_stack = $5::jsonb,
         updated_at = now()
     where id = $1
     returning id, owner_id, name, description, workspace_path, default_branch, tech_stack, created_at, updated_at`,
    [
      projectId,
      patch.name ?? current.name,
      patch.description ?? current.description,
      patch.defaultBranch ?? current.defaultBranch,
      JSON.stringify(patch.techStack ?? current.techStack),
    ],
  );
  return toProjectRecord({ ...rows[0], member_role: current.role }, userId);
}

export async function deleteProjectForUser(
  userId: string,
  projectId: string,
  sqlOverride?: SqlClient,
): Promise<{ deleted: true; id: string }> {
  const current = await getProjectForUser(userId, projectId, sqlOverride);
  if (current.ownerId !== userId) {
    throw new ProjectForbiddenError("Only the project owner can delete a project.");
  }
  const sql = await resolveSql(sqlOverride);
  await sql.query("delete from ide_projects where id = $1 and owner_id = $2", [projectId, userId]);
  return { deleted: true, id: projectId };
}
