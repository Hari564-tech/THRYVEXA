import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { getProjectForUser, type SqlClient } from "../projects/projects.server.ts";
import { isProtectedWorkspacePath, PathSecurityError, resolveSafeWorkspacePath } from "../security/path-guard.ts";
import { redactSecrets } from "../security/redact.ts";
import { inferLanguage } from "./workspace-reader.server.ts";

export class ProtectedPathError extends Error {
  readonly status = 403;
  constructor(message: string) {
    super(message);
    this.name = "ProtectedPathError";
  }
}

export class FileConflictError extends Error {
  readonly status = 409;
  constructor(message = "File was modified on disk since it was opened. Reload before overwriting.") {
    super(message);
    this.name = "FileConflictError";
  }
}

export interface FileDiffRecord {
  op: "create" | "write" | "patch" | "rename" | "delete";
  path: string;
  previousPath?: string;
  beforeContent: string | null;
  afterContent: string | null;
  beforeSha256: string | null;
  afterSha256: string | null;
  unifiedDiff: string;
}

export interface ChangeSetRecord {
  id: string;
  projectId: string;
  runId: string | null;
  taskId: string | null;
  agentId: string;
  summary: string;
  diffs: FileDiffRecord[];
  status: "pending_review" | "applied" | "rolled_back" | "rejected";
  createdAt: string;
}

const MAX_WRITE_BYTES = 512 * 1024;

function sha256Text(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function iso(v: unknown): string {
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "string" && v) return v;
  return new Date().toISOString();
}

async function resolveSql(sqlOverride?: SqlClient): Promise<SqlClient> {
  if (sqlOverride) return sqlOverride;
  const { getSql } = await import("@/lib/db");
  return getSql();
}

function assertWritablePath(workspaceRoot: string, requestedPath: string) {
  const safe = resolveSafeWorkspacePath(workspaceRoot, requestedPath);
  const guard = isProtectedWorkspacePath(safe.relativePath);
  if (guard.protected) {
    throw new ProtectedPathError(guard.reason || `Protected path cannot be modified: ${safe.relativePath}`);
  }
  return safe;
}

/**
 * Generates a readable line-level unified diff between two text snapshots.
 */
export function createUnifiedDiff(relPath: string, beforeText: string | null, afterText: string | null): string {
  const beforeLines = beforeText === null ? [] : beforeText.split(/\r?\n/);
  const afterLines = afterText === null ? [] : afterText.split(/\r?\n/);
  const out: string[] = [
    `--- a/${relPath}`,
    `+++ b/${relPath}`,
    `@@ -1,${beforeLines.length} +1,${afterLines.length} @@`,
  ];

  const maxLines = Math.max(beforeLines.length, afterLines.length);
  let shown = 0;
  for (let i = 0; i < maxLines && shown < 160; i += 1) {
    const a = beforeLines[i];
    const b = afterLines[i];
    if (a === b) {
      if (a !== undefined && i < 6) {
        out.push(` ${a}`);
        shown += 1;
      }
      continue;
    }
    if (a !== undefined) {
      out.push(`-${a}`);
      shown += 1;
    }
    if (b !== undefined) {
      out.push(`+${b}`);
      shown += 1;
    }
  }
  if (maxLines > shown && maxLines > 160) {
    out.push(`... (${maxLines - 160} more lines changed)`);
  }
  return redactSecrets(out.join("\n"));
}

function atomicWriteUtf8(targetAbsPath: string, content: string) {
  mkdirSync(dirname(targetAbsPath), { recursive: true });
  const tmpPath = join(
    dirname(targetAbsPath),
    `.nexus-tmp-${process.pid}-${randomUUID().slice(0, 8)}`,
  );
  writeFileSync(tmpPath, content, "utf8");
  renameSync(tmpPath, targetAbsPath);
}

async function persistChangeSet(
  sql: SqlClient,
  input: {
    projectId: string;
    runId?: string | null;
    taskId?: string | null;
    agentId: string;
    summary: string;
    diffs: FileDiffRecord[];
    status?: ChangeSetRecord["status"];
  },
): Promise<ChangeSetRecord> {
  const id = `chg_${randomUUID()}`;
  const status = input.status ?? "applied";
  const rows = await sql.query<{
    id: string;
    project_id: string;
    run_id: string | null;
    task_id: string | null;
    agent_id: string;
    summary: string;
    diffs: unknown;
    status: ChangeSetRecord["status"];
    created_at: unknown;
  }>(
    `insert into ide_change_sets (id, project_id, run_id, task_id, agent_id, summary, diffs, status)
     values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)
     returning *`,
    [
      id,
      input.projectId,
      input.runId ?? null,
      input.taskId ?? null,
      input.agentId,
      redactSecrets(input.summary).slice(0, 500),
      JSON.stringify(input.diffs),
      status,
    ],
  );
  const r = rows[0];
  return {
    id: r.id,
    projectId: r.project_id,
    runId: r.run_id,
    taskId: r.task_id,
    agentId: r.agent_id,
    summary: r.summary,
    diffs: input.diffs,
    status: r.status,
    createdAt: iso(r.created_at),
  };
}

export async function writeWorkspaceFileMutation(options: {
  userId: string;
  projectId: string;
  workspaceRoot: string;
  path: string;
  content: string;
  mode?: "create" | "write";
  expectedSha256?: string | null;
  agentId?: string;
  runId?: string | null;
  taskId?: string | null;
  sqlOverride?: SqlClient;
}): Promise<{
  file: { path: string; language: string; content: string; sha256: string; size: number };
  changeSet: ChangeSetRecord;
}> {
  const safe = assertWritablePath(options.workspaceRoot, options.path);
  if (Buffer.byteLength(options.content, "utf8") > MAX_WRITE_BYTES) {
    throw new Error("Content exceeds 512 KB file write limit.");
  }

  const sql = await resolveSql(options.sqlOverride);
  await getProjectForUser(options.userId, options.projectId, sql);

  const existed = existsSync(safe.absolutePath);
  if (options.mode === "create" && existed) {
    throw new FileConflictError(`File already exists: ${safe.relativePath}`);
  }

  let beforeContent: string | null = null;
  let beforeSha256: string | null = null;
  if (existed) {
    const st = statSync(safe.absolutePath);
    if (!st.isFile()) {
      throw new PathSecurityError("INVALID_CHARS", "Target path is a directory.");
    }
    beforeContent = readFileSync(safe.absolutePath, "utf8");
    beforeSha256 = sha256Text(beforeContent);
    if (options.expectedSha256 && options.expectedSha256 !== beforeSha256) {
      throw new FileConflictError();
    }
  }

  atomicWriteUtf8(safe.absolutePath, options.content);
  const afterSha256 = sha256Text(options.content);
  const diff: FileDiffRecord = {
    op: existed ? "write" : "create",
    path: safe.relativePath,
    beforeContent,
    afterContent: options.content,
    beforeSha256,
    afterSha256,
    unifiedDiff: createUnifiedDiff(safe.relativePath, beforeContent, options.content),
  };

  const changeSet = await persistChangeSet(sql, {
    projectId: options.projectId,
    runId: options.runId,
    taskId: options.taskId,
    agentId: options.agentId ?? "user",
    summary: `${existed ? "Updated" : "Created"} ${safe.relativePath}`,
    diffs: [diff],
  });

  return {
    file: {
      path: safe.relativePath,
      language: inferLanguage(safe.relativePath),
      content: options.content,
      sha256: afterSha256,
      size: Buffer.byteLength(options.content, "utf8"),
    },
    changeSet,
  };
}

export async function patchWorkspaceFileMutation(options: {
  userId: string;
  projectId: string;
  workspaceRoot: string;
  path: string;
  search: string;
  replace: string;
  agentId?: string;
  sqlOverride?: SqlClient;
}): Promise<{
  file: { path: string; language: string; content: string; sha256: string; size: number };
  changeSet: ChangeSetRecord;
}> {
  const safe = assertWritablePath(options.workspaceRoot, options.path);
  const sql = await resolveSql(options.sqlOverride);
  await getProjectForUser(options.userId, options.projectId, sql);

  if (!existsSync(safe.absolutePath)) {
    throw new Error(`Target file not found: ${safe.relativePath}`);
  }
  const beforeContent = readFileSync(safe.absolutePath, "utf8");
  const idx = beforeContent.indexOf(options.search);
  if (idx === -1) {
    throw new FileConflictError("Patch target text no longer matches disk content.");
  }

  const afterContent =
    beforeContent.slice(0, idx) + options.replace + beforeContent.slice(idx + options.search.length);
  return writeWorkspaceFileMutation({
    ...options,
    content: afterContent,
    mode: "write",
    expectedSha256: sha256Text(beforeContent),
  });
}

export async function renameWorkspaceFileMutation(options: {
  userId: string;
  projectId: string;
  workspaceRoot: string;
  fromPath: string;
  toPath: string;
  agentId?: string;
  sqlOverride?: SqlClient;
}): Promise<{ fromPath: string; toPath: string; changeSet: ChangeSetRecord }> {
  const src = assertWritablePath(options.workspaceRoot, options.fromPath);
  const dst = assertWritablePath(options.workspaceRoot, options.toPath);
  const sql = await resolveSql(options.sqlOverride);
  await getProjectForUser(options.userId, options.projectId, sql);

  if (!existsSync(src.absolutePath)) {
    throw new Error(`Source file not found: ${src.relativePath}`);
  }
  if (existsSync(dst.absolutePath)) {
    throw new FileConflictError(`Destination already exists: ${dst.relativePath}`);
  }

  const content = readFileSync(src.absolutePath, "utf8");
  mkdirSync(dirname(dst.absolutePath), { recursive: true });
  renameSync(src.absolutePath, dst.absolutePath);

  const hash = sha256Text(content);
  const changeSet = await persistChangeSet(sql, {
    projectId: options.projectId,
    agentId: options.agentId ?? "user",
    summary: `Renamed ${src.relativePath} -> ${dst.relativePath}`,
    diffs: [
      {
        op: "rename",
        path: dst.relativePath,
        previousPath: src.relativePath,
        beforeContent: content,
        afterContent: content,
        beforeSha256: hash,
        afterSha256: hash,
        unifiedDiff: `rename from ${src.relativePath}\nrename to ${dst.relativePath}`,
      },
    ],
  });

  return { fromPath: src.relativePath, toPath: dst.relativePath, changeSet };
}

export async function deleteWorkspaceFileMutation(options: {
  userId: string;
  projectId: string;
  workspaceRoot: string;
  path: string;
  agentId?: string;
  sqlOverride?: SqlClient;
}): Promise<{ deleted: true; path: string; changeSet: ChangeSetRecord }> {
  const safe = assertWritablePath(options.workspaceRoot, options.path);
  const sql = await resolveSql(options.sqlOverride);
  await getProjectForUser(options.userId, options.projectId, sql);

  if (!existsSync(safe.absolutePath)) {
    throw new Error(`File not found: ${safe.relativePath}`);
  }
  const st = statSync(safe.absolutePath);
  if (!st.isFile()) {
    throw new ProtectedPathError("Recursive directory deletion is blocked by workspace policy.");
  }

  const beforeContent = readFileSync(safe.absolutePath, "utf8");
  const beforeSha256 = sha256Text(beforeContent);
  unlinkSync(safe.absolutePath);

  const changeSet = await persistChangeSet(sql, {
    projectId: options.projectId,
    agentId: options.agentId ?? "user",
    summary: `Deleted ${safe.relativePath}`,
    diffs: [
      {
        op: "delete",
        path: safe.relativePath,
        beforeContent,
        afterContent: null,
        beforeSha256,
        afterSha256: null,
        unifiedDiff: createUnifiedDiff(safe.relativePath, beforeContent, null),
      },
    ],
  });

  return { deleted: true, path: safe.relativePath, changeSet };
}

export async function createWorkspaceDirectoryMutation(options: {
  userId: string;
  projectId: string;
  workspaceRoot: string;
  path: string;
  sqlOverride?: SqlClient;
}): Promise<{ created: true; path: string }> {
  const safe = assertWritablePath(options.workspaceRoot, options.path);
  const sql = await resolveSql(options.sqlOverride);
  await getProjectForUser(options.userId, options.projectId, sql);
  if (existsSync(safe.absolutePath)) {
    const st = statSync(safe.absolutePath);
    if (!st.isDirectory()) {
      throw new FileConflictError(`A file already exists at ${safe.relativePath}.`);
    }
    return { created: true, path: safe.relativePath };
  }
  mkdirSync(safe.absolutePath, { recursive: true });
  return { created: true, path: safe.relativePath };
}

export async function listChangeSets(
  userId: string,
  projectId: string,
  sqlOverride?: SqlClient,
): Promise<ChangeSetRecord[]> {
  const sql = await resolveSql(sqlOverride);
  await getProjectForUser(userId, projectId, sql);

  const rows = await sql.query<{
    id: string;
    project_id: string;
    run_id: string | null;
    task_id: string | null;
    agent_id: string;
    summary: string;
    diffs: unknown;
    status: ChangeSetRecord["status"];
    created_at: unknown;
  }>("select * from ide_change_sets where project_id = $1 order by created_at desc limit 40", [projectId]);

  return rows.map((r) => {
    const parsedDiffs =
      typeof r.diffs === "string"
        ? (JSON.parse(r.diffs) as FileDiffRecord[])
        : Array.isArray(r.diffs)
          ? (r.diffs as FileDiffRecord[])
          : [];
    return {
      id: r.id,
      projectId: r.project_id,
      runId: r.run_id,
      taskId: r.task_id,
      agentId: r.agent_id,
      summary: r.summary,
      diffs: parsedDiffs,
      status: r.status,
      createdAt: iso(r.created_at),
    };
  });
}

export async function rollbackChangeSet(
  userId: string,
  projectId: string,
  changeSetId: string,
  workspaceRoot: string,
  sqlOverride?: SqlClient,
): Promise<{ rolledBack: true; changeSetId: string; restoredPaths: string[] }> {
  const sql = await resolveSql(sqlOverride);
  await getProjectForUser(userId, projectId, sql);

  const rows = await sql.query<{
    id: string;
    project_id: string;
    diffs: unknown;
    status: string;
  }>("select id, project_id, diffs, status from ide_change_sets where id = $1 and project_id = $2", [
    changeSetId,
    projectId,
  ]);
  const row = rows[0];
  if (!row) throw new Error("Change set not found.");
  if (row.status === "rolled_back") {
    throw new FileConflictError("Change set was already rolled back.");
  }

  const diffs: FileDiffRecord[] =
    typeof row.diffs === "string"
      ? (JSON.parse(row.diffs) as FileDiffRecord[])
      : Array.isArray(row.diffs)
        ? (row.diffs as FileDiffRecord[])
        : [];

  const restoredPaths: string[] = [];
  for (const d of [...diffs].reverse()) {
    const target = assertWritablePath(workspaceRoot, d.path);
    if (d.op === "rename" && d.previousPath) {
      const prev = assertWritablePath(workspaceRoot, d.previousPath);
      if (existsSync(target.absolutePath)) {
        mkdirSync(dirname(prev.absolutePath), { recursive: true });
        renameSync(target.absolutePath, prev.absolutePath);
      }
      restoredPaths.push(prev.relativePath);
      continue;
    }
    if (d.beforeContent === null) {
      if (existsSync(target.absolutePath)) unlinkSync(target.absolutePath);
      restoredPaths.push(target.relativePath);
    } else {
      atomicWriteUtf8(target.absolutePath, d.beforeContent);
      restoredPaths.push(target.relativePath);
    }
  }

  await sql.query("update ide_change_sets set status = 'rolled_back' where id = $1", [changeSetId]);
  return { rolledBack: true, changeSetId, restoredPaths };
}
