import { getSql } from "@/lib/db";
import {
  knowledgeDigest,
  sanitizeSnapshot,
  type ClientSnapshot,
  type StoredSnapshot,
} from "@/lib/workspace-schema";

function requireUserRowId(userId: string): string {
  const clean = userId.trim();
  if (!clean) {
    throw new Error("Authenticated userId is required for workspace snapshot operations.");
  }
  return `user:${clean}`;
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

function iso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string" && value) return value;
  return new Date().toISOString();
}

export async function loadUserWorkspaceSnapshot(userId: string): Promise<StoredSnapshot | null> {
  const sql = await getSql();
  const rows = await sql.query<{ revision: number; payload: unknown; updated_at: unknown }>(
    "select revision, payload, updated_at from workspace_state where id = $1",
    [requireUserRowId(userId)],
  );
  const row = rows[0];
  if (!row) return null;
  const clean = sanitizeSnapshot(asObject(row.payload));
  if (!clean.ok) return null;
  return {
    ...clean.value,
    revision: Number(row.revision) || 0,
    updatedAt: iso(row.updated_at),
  };
}

export async function saveUserWorkspaceSnapshot(
  userId: string,
  input: unknown,
): Promise<StoredSnapshot> {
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
    [requireUserRowId(userId), JSON.stringify(clean.value)],
  );
  const row = rows[0];
  return {
    ...clean.value,
    revision: Number(row?.revision) || 1,
    updatedAt: iso(row?.updated_at),
  };
}

export async function loadUserKnowledgeDigest(userId: string, question: string): Promise<string> {
  try {
    const saved = await loadUserWorkspaceSnapshot(userId);
    if (!saved) return "";
    return knowledgeDigest(saved.knowledge, question);
  } catch {
    return "";
  }
}

export async function getUserUsageTokens(userId: string): Promise<number> {
  try {
    const sql = await getSql();
    const rows = await sql.query<{ tokens: number }>(
      "select coalesce(sum(prompt_tokens + completion_tokens), 0) as tokens from ide_model_usage where user_id = $1",
      [userId.trim()],
    );
    return Number(rows[0]?.tokens) || 0;
  } catch {
    return 0;
  }
}

export type { ClientSnapshot, StoredSnapshot };
