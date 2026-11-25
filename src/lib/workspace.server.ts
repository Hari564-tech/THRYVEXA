import { getSql } from "@/lib/db";
import { knowledgeDigest, sanitizeSnapshot, type ClientSnapshot, type StoredSnapshot } from "@/lib/workspace-schema";

const DEFAULT_ROW_ID = "default";
const hits = new Map<string, number[]>();

function workspaceRowId(userId?: string | null) {
  const clean = userId?.trim();
  return clean ? `user:${clean}` : DEFAULT_ROW_ID;
}

function asObject(value: unknown): unknown {
  if (typeof value === "string") {
    try {
      return JSON.parse(value) as unknown;
    } catch {
      return null;
    }
  }
  return value;
}

function iso(value: unknown) {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string" && value) return value;
  return new Date().toISOString();
}

export async function loadWorkspace(userId?: string | null): Promise<StoredSnapshot | null> {
  const sql = await getSql();
  const rows = await sql.query<{ revision: number; payload: unknown; updated_at: unknown }>(
    "select revision, payload, updated_at from workspace_state where id = $1",
    [workspaceRowId(userId)],
  );
  const row = rows[0];
  if (!row) return null;
  const clean = sanitizeSnapshot(asObject(row.payload));
  if (!clean.ok) return null;
  return { ...clean.value, revision: Number(row.revision) || 0, updatedAt: iso(row.updated_at) };
}

export async function saveWorkspace(input: unknown, userId?: string | null): Promise<StoredSnapshot> {
  const clean = sanitizeSnapshot(input);
  if (!clean.ok) throw new Error(clean.error);
  const sql = await getSql();
  const rows = await sql.query<{ revision: number; updated_at: unknown }>(
    `insert into workspace_state (id, revision, payload)
     values ($1, 1, $2::jsonb)
     on conflict (id) do update set
       revision = workspace_state.revision + 1,
       payload = excluded.payload,
       updated_at = now()
     returning revision, updated_at`,
    [workspaceRowId(userId), JSON.stringify(clean.value)],
  );
  const row = rows[0];
  return {
    ...clean.value,
    revision: Number(row?.revision) || 1,
    updatedAt: iso(row?.updated_at),
  };
}

export async function knowledgeForPrompt(question: string) {
  try {
    const saved = await loadWorkspace();
    if (!saved) return "";
    return knowledgeDigest(saved.knowledge, question);
  } catch {
    return "";
  }
}

export async function recordUsage(tokens: number, provider: string) {
  const amount = Math.max(0, Math.min(20_000, Math.round(tokens)));
  if (!amount) return;
  try {
    const sql = await getSql();
    await sql.query("insert into usage_log (kind, tokens, provider) values ($1, $2, $3)", [
      "chat",
      amount,
      provider.slice(0, 24),
    ]);
  } catch (err) {
    console.error("[usage] write failed", err);
  }
}

export async function usageTokens() {
  try {
    const sql = await getSql();
    const rows = await sql.query<{ tokens: number }>("select coalesce(sum(tokens), 0) as tokens from usage_log");
    return Number(rows[0]?.tokens) || 0;
  } catch {
    return 0;
  }
}

export function allowChat(request: Request, limit = 20) {
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  const ip = forwarded || "local";
  const now = Date.now();
  const recent = (hits.get(ip) ?? []).filter((time) => now - time < 60_000);
  if (recent.length >= limit) {
    hits.set(ip, recent);
    return false;
  }
  recent.push(now);
  hits.set(ip, recent);
  return true;
}

export type { ClientSnapshot };
