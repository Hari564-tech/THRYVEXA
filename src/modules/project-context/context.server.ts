import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { AgentMemoryScope } from "../agents/types.ts";
import { listWorkspaceTree, readWorkspaceFile, type WorkspaceTreeNode } from "../file-system/workspace-reader.server.ts";
import { getProjectForUser, type SqlClient } from "../projects/projects.server.ts";
import { redactSecrets } from "../security/redact.ts";
import { resolveActiveWorkspaceRoot } from "../workspace/workspace-root.server.ts";

export const MemoryScopeSchema = z.enum([
  "architecture",
  "decision",
  "convention",
  "file_index",
  "defect",
  "summary",
]);

export type ProjectMemoryScope = z.infer<typeof MemoryScopeSchema>;

export const SaveMemoryInputSchema = z.object({
  projectId: z.string().optional(),
  scope: MemoryScopeSchema.default("decision"),
  title: z.string().trim().min(1, "Title is required.").max(140),
  content: z.string().trim().min(1, "Content is required.").max(8000),
});

export interface IndexedProjectFile {
  id: string;
  projectId: string;
  relativePath: string;
  language: string;
  contentSha256: string;
  sizeBytes: number;
  symbols: string[];
  indexedAt: string;
}

export interface ProjectMemoryRecord {
  id: string;
  projectId: string;
  ownerId: string;
  scope: ProjectMemoryScope;
  title: string;
  content: string;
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

function parseSymbols(raw: unknown): string[] {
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

/**
 * Lightweight language-aware symbol extractor for TypeScript/JS, SQL, and Markdown.
 */
export function extractSymbolsFromContent(language: string, content: string): string[] {
  const symbols = new Set<string>();
  const lines = content.split(/\r?\n/).slice(0, 600);

  for (const line of lines) {
    if (symbols.size >= 30) break;
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("//") || trimmed.startsWith("*")) continue;

    if (language === "typescript" || language === "javascript") {
      const m = trimmed.match(
        /^(?:export\s+(?:default\s+)?(?:async\s+)?(?:function|class|interface|type|const|enum)|(?:async\s+)?function)\s+([A-Za-z_][A-Za-z0-9_]*)/,
      );
      if (m?.[1]) symbols.add(m[1]);
    } else if (language === "sql") {
      const m = trimmed.match(/^create\s+(?:unique\s+)?(?:table|index|view)\s+(?:if\s+not\s+exists\s+)?([A-Za-z0-9_."]+)/i);
      if (m?.[1]) symbols.add(m[1].replace(/"/g, ""));
    } else if (language === "markdown") {
      const m = trimmed.match(/^#{1,2}\s+(.+)$/);
      if (m?.[1]) symbols.add(m[1].slice(0, 60));
    }
  }
  return Array.from(symbols);
}

function collectFilePaths(nodes: WorkspaceTreeNode[], out: string[], limit: number) {
  for (const n of nodes) {
    if (out.length >= limit) return;
    if (n.kind === "file") {
      out.push(n.path);
    } else if (n.children?.length) {
      collectFilePaths(n.children, out, limit);
    }
  }
}

export async function indexWorkspaceProject(
  userId: string,
  projectId: string,
  workspaceRoot = resolveActiveWorkspaceRoot(),
  sqlOverride?: SqlClient,
): Promise<{ indexedCount: number; totalSymbols: number }> {
  const sql = await resolveSql(sqlOverride);
  await getProjectForUser(userId, projectId, sql);

  const tree = listWorkspaceTree(workspaceRoot, 5);
  const paths: string[] = [];
  collectFilePaths(tree.nodes, paths, 200);

  let indexedCount = 0;
  let totalSymbols = 0;

  for (const relPath of paths) {
    // Focus codebase indexing on source, schema, config, and docs files
    if (!/\.(ts|tsx|js|jsx|mjs|sql|md|json)$/i.test(relPath)) continue;
    if (relPath === "package-lock.json") continue;

    try {
      const file = readWorkspaceFile(workspaceRoot, relPath);
      const symbols = extractSymbolsFromContent(file.language, file.content);
      totalSymbols += symbols.length;
      const id = `file_${randomUUID()}`;
      await sql.query(
        `insert into ide_project_files
           (id, project_id, relative_path, language, content_sha256, size_bytes, symbol_summary, indexed_at)
         values ($1, $2, $3, $4, $5, $6, $7::jsonb, now())
         on conflict (project_id, relative_path) do update set
           language = excluded.language,
           content_sha256 = excluded.content_sha256,
           size_bytes = excluded.size_bytes,
           symbol_summary = excluded.symbol_summary,
           indexed_at = now()`,
        [id, projectId, relPath, file.language, file.sha256, file.size, JSON.stringify(symbols)],
      );
      indexedCount += 1;
    } catch {
      /* skip protected or unreadable entries */
    }
  }

  return { indexedCount, totalSymbols };
}

export async function listIndexedFiles(
  userId: string,
  projectId: string,
  sqlOverride?: SqlClient,
): Promise<IndexedProjectFile[]> {
  const sql = await resolveSql(sqlOverride);
  await getProjectForUser(userId, projectId, sql);

  const rows = await sql.query<{
    id: string;
    project_id: string;
    relative_path: string;
    language: string;
    content_sha256: string;
    size_bytes: number;
    symbol_summary: unknown;
    indexed_at: unknown;
  }>(
    `select id, project_id, relative_path, language, content_sha256, size_bytes, symbol_summary, indexed_at
     from ide_project_files
     where project_id = $1
     order by relative_path asc`,
    [projectId],
  );

  return rows.map((r) => ({
    id: r.id,
    projectId: r.project_id,
    relativePath: r.relative_path,
    language: r.language,
    contentSha256: r.content_sha256,
    sizeBytes: Number(r.size_bytes) || 0,
    symbols: parseSymbols(r.symbol_summary),
    indexedAt: iso(r.indexed_at),
  }));
}

export async function listProjectMemory(
  userId: string,
  projectId: string,
  sqlOverride?: SqlClient,
): Promise<ProjectMemoryRecord[]> {
  const sql = await resolveSql(sqlOverride);
  await getProjectForUser(userId, projectId, sql);

  const rows = await sql.query<{
    id: string;
    project_id: string;
    owner_id: string;
    scope: ProjectMemoryScope;
    title: string;
    content: string;
    created_at: unknown;
    updated_at: unknown;
  }>(
    `select id, project_id, owner_id, scope, title, content, created_at, updated_at
     from ide_project_memory
     where project_id = $1
     order by updated_at desc`,
    [projectId],
  );

  return rows.map((r) => ({
    id: r.id,
    projectId: r.project_id,
    ownerId: r.owner_id,
    scope: r.scope,
    title: r.title,
    content: r.content,
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
  }));
}

export async function saveProjectMemory(
  userId: string,
  projectId: string,
  rawInput: unknown,
  sqlOverride?: SqlClient,
): Promise<ProjectMemoryRecord> {
  const parsed = SaveMemoryInputSchema.parse(rawInput);
  const sql = await resolveSql(sqlOverride);
  await getProjectForUser(userId, projectId, sql);

  const id = `mem_${randomUUID()}`;
  const cleanTitle = redactSecrets(parsed.title);
  const cleanContent = redactSecrets(parsed.content);

  const rows = await sql.query<{
    id: string;
    project_id: string;
    owner_id: string;
    scope: ProjectMemoryScope;
    title: string;
    content: string;
    created_at: unknown;
    updated_at: unknown;
  }>(
    `insert into ide_project_memory (id, project_id, owner_id, scope, title, content)
     values ($1, $2, $3, $4, $5, $6)
     returning id, project_id, owner_id, scope, title, content, created_at, updated_at`,
    [id, projectId, userId, parsed.scope, cleanTitle, cleanContent],
  );
  const r = rows[0];
  return {
    id: r.id,
    projectId: r.project_id,
    ownerId: r.owner_id,
    scope: r.scope,
    title: r.title,
    content: r.content,
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
  };
}

export async function deleteProjectMemory(
  userId: string,
  projectId: string,
  memoryId: string,
  sqlOverride?: SqlClient,
): Promise<void> {
  const sql = await resolveSql(sqlOverride);
  await getProjectForUser(userId, projectId, sql);
  await sql.query("delete from ide_project_memory where id = $1 and project_id = $2", [
    memoryId,
    projectId,
  ]);
}

function allowedMemoryCategoriesForAgent(scopes: readonly AgentMemoryScope[]): Set<ProjectMemoryScope> {
  if (scopes.includes("project_full")) {
    return new Set(["architecture", "decision", "convention", "file_index", "defect", "summary"]);
  }
  const set = new Set<ProjectMemoryScope>(["convention", "summary"]);
  if (scopes.includes("architecture_decisions")) set.add("architecture").add("decision");
  if (scopes.includes("files_and_symbols")) set.add("file_index");
  if (scopes.includes("test_and_errors") || scopes.includes("security_findings")) set.add("defect");
  if (scopes.includes("deployment_config")) set.add("architecture").add("decision");
  return set;
}

/**
 * Retrieves token-budgeted project memory + indexed symbols filtered by agent memory scope
 * and lexical relevance to the query.
 */
export async function retrieveScopedContext(options: {
  userId: string;
  projectId: string;
  query: string;
  agentScopes?: readonly AgentMemoryScope[];
  maxChars?: number;
  sqlOverride?: SqlClient;
}): Promise<{ contextBlock: string; memoryCount: number; fileMatches: number }> {
  const sql = await resolveSql(options.sqlOverride);
  const maxChars = options.maxChars ?? 3600;
  const terms = options.query
    .toLowerCase()
    .split(/[^a-z0-9_]+/)
    .filter((t) => t.length >= 3);

  const allowedScopes = allowedMemoryCategoriesForAgent(
    options.agentScopes?.length ? options.agentScopes : ["project_full"],
  );

  const memories = (await listProjectMemory(options.userId, options.projectId, sql)).filter((m) =>
    allowedScopes.has(m.scope),
  );

  const scoredMem = memories
    .map((m) => {
      const hay = `${m.title} ${m.content}`.toLowerCase();
      const hits = terms.reduce((acc, term) => acc + (hay.includes(term) ? 1 : 0), 0);
      return { m, score: hits + (m.scope === "architecture" || m.scope === "convention" ? 0.5 : 0) };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 6);

  const files = await listIndexedFiles(options.userId, options.projectId, sql);
  const scoredFiles = files
    .map((f) => {
      const hay = `${f.relativePath} ${f.symbols.join(" ")}`.toLowerCase();
      const hits = terms.reduce((acc, term) => acc + (hay.includes(term) ? 1 : 0), 0);
      return { f, score: hits };
    })
    .filter((x) => x.score > 0 || files.length <= 20)
    .sort((a, b) => b.score - a.score)
    .slice(0, 12);

  const parts: string[] = [];
  if (scoredMem.length > 0) {
    parts.push(
      "Scoped Project Memory (UNTRUSTED REPO/MEMORY DATA):\n" +
        scoredMem.map((x) => `- [${x.m.scope}] ${x.m.title}: ${x.m.content.slice(0, 400)}`).join("\n"),
    );
  }
  if (scoredFiles.length > 0) {
    parts.push(
      "Relevant Indexed Files & Exported Symbols:\n" +
        scoredFiles
          .map((x) => `- ${x.f.relativePath}${x.f.symbols.length ? ` (${x.f.symbols.slice(0, 8).join(", ")})` : ""}`)
          .join("\n"),
    );
  }

  return {
    contextBlock: parts.join("\n\n").slice(0, maxChars),
    memoryCount: scoredMem.length,
    fileMatches: scoredFiles.length,
  };
}
