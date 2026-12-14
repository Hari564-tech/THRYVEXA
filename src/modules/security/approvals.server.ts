import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import type { SqlClient } from "../projects/projects.server.ts";
import {
  ApprovalDecisionInputSchema,
  ApprovalRequestInputSchema,
  type ApprovalAuthorityLevel,
  type ApprovalRecord,
  type ApprovalRequestInput,
  type ApprovalSource,
  type ApprovalStatus,
} from "../shared/contracts.ts";
import { redactSecrets } from "./redact.ts";

export class ApprovalValidationError extends Error {
  readonly status = 400;
  constructor(message: string) {
    super(message);
    this.name = "ApprovalValidationError";
  }
}

export class ApprovalNotFoundError extends Error {
  readonly status = 404;
  constructor(message = "Approval request not found.") {
    super(message);
    this.name = "ApprovalNotFoundError";
  }
}

export class ApprovalDeniedError extends Error {
  readonly status = 403;
  constructor(message = "Approval required or denied.") {
    super(message);
    this.name = "ApprovalDeniedError";
  }
}

export class ApprovalConflictError extends Error {
  readonly status = 409;
  constructor(message = "Approval request has already been decided.") {
    super(message);
    this.name = "ApprovalConflictError";
  }
}

interface RawApprovalRow {
  id: string;
  user_id: string;
  project_id: string | null;
  source: string;
  run_id: string | null;
  action_type: string;
  authority_level: number;
  target: string;
  payload_preview: string;
  artifact_hash: string;
  status: string;
  decision_note: string | null;
  decided_at: unknown;
  created_at: unknown;
}

async function resolveSql(sqlOverride?: SqlClient): Promise<SqlClient> {
  if (sqlOverride) return sqlOverride;
  const { getSql } = await import("@/lib/db");
  return getSql();
}

function isoString(v: unknown): string {
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "string" && v) return v;
  return new Date().toISOString();
}

function nullableIsoString(v: unknown): string | null {
  if (!v) return null;
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "string" && v) return v;
  return null;
}

function toApprovalRecord(row: RawApprovalRow): ApprovalRecord {
  const level = Math.min(5, Math.max(1, Number(row.authority_level) || 3)) as ApprovalAuthorityLevel;
  return {
    id: row.id,
    userId: row.user_id,
    projectId: row.project_id ?? null,
    source: row.source as ApprovalSource,
    runId: row.run_id ?? null,
    actionType: row.action_type,
    authorityLevel: level,
    target: row.target,
    payloadPreview: row.payload_preview,
    artifactHash: row.artifact_hash,
    status: row.status as ApprovalStatus,
    decisionNote: row.decision_note ?? null,
    decidedAt: nullableIsoString(row.decided_at),
    createdAt: isoString(row.created_at),
  };
}

function safeHashMatch(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  return timingSafeEqual(bufA, bufB);
}

/**
 * Deterministic SHA-256 artifact hash for binding an approval request to a concrete payload.
 */
export function computeApprovalArtifactHash(payload: unknown): string {
  const normalized =
    typeof payload === "string"
      ? payload
      : JSON.stringify(payload ?? null, (_key, val: unknown) => {
          if (val && typeof val === "object" && !Array.isArray(val)) {
            const sorted: Record<string, unknown> = {};
            for (const k of Object.keys(val as Record<string, unknown>).sort()) {
              sorted[k] = (val as Record<string, unknown>)[k];
            }
            return sorted;
          }
          return val;
        });
  return createHash("sha256").update(normalized).digest("hex");
}

export async function createApprovalRequest(
  rawInput: ApprovalRequestInput,
  sqlOverride?: SqlClient,
): Promise<ApprovalRecord> {
  const parsed = ApprovalRequestInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new ApprovalValidationError(
      parsed.error.issues[0]?.message || "Invalid approval request payload.",
    );
  }
  const input = parsed.data;
  const sql = await resolveSql(sqlOverride);
  const id = `apr_${randomUUID()}`;
  const cleanPreview = redactSecrets(input.payloadPreview).slice(0, 4000);
  const cleanTarget = redactSecrets(input.target).slice(0, 1024);

  const rows = await sql.query<RawApprovalRow>(
    `insert into ide_approval_requests (
       id, user_id, project_id, source, run_id, action_type, authority_level,
       target, payload_preview, artifact_hash, status
     ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'pending')
     returning *`,
    [
      id,
      input.userId,
      input.projectId ?? null,
      input.source,
      input.runId ?? null,
      input.actionType,
      input.authorityLevel,
      cleanTarget,
      cleanPreview,
      input.artifactHash,
    ],
  );
  return toApprovalRecord(rows[0]);
}

export async function listApprovalRequests(
  userId: string,
  options: {
    status?: ApprovalStatus;
    source?: ApprovalSource;
    projectId?: string;
    runId?: string;
    limit?: number;
  } = {},
  sqlOverride?: SqlClient,
): Promise<ApprovalRecord[]> {
  const sql = await resolveSql(sqlOverride);
  const clauses: string[] = ["user_id = $1"];
  const params: unknown[] = [userId];

  if (options.status) {
    params.push(options.status);
    clauses.push(`status = $${params.length}`);
  }
  if (options.source) {
    params.push(options.source);
    clauses.push(`source = $${params.length}`);
  }
  if (options.projectId) {
    params.push(options.projectId);
    clauses.push(`project_id = $${params.length}`);
  }
  if (options.runId) {
    params.push(options.runId);
    clauses.push(`run_id = $${params.length}`);
  }

  const limit = Math.min(Math.max(Number(options.limit) || 50, 1), 200);
  params.push(limit);

  const rows = await sql.query<RawApprovalRow>(
    `select * from ide_approval_requests
     where ${clauses.join(" and ")}
     order by created_at desc
     limit $${params.length}`,
    params,
  );
  return rows.map(toApprovalRecord);
}

export async function getApprovalRequest(
  id: string,
  userId: string,
  sqlOverride?: SqlClient,
): Promise<ApprovalRecord | null> {
  const cleanId = id.trim();
  if (!cleanId) return null;
  const sql = await resolveSql(sqlOverride);
  const rows = await sql.query<RawApprovalRow>(
    `select * from ide_approval_requests where id = $1 and user_id = $2 limit 1`,
    [cleanId, userId],
  );
  return rows[0] ? toApprovalRecord(rows[0]) : null;
}

export async function decideApprovalRequest(
  params: {
    id: string;
    userId: string;
    decision: "approved" | "denied";
    note?: string;
  },
  sqlOverride?: SqlClient,
): Promise<ApprovalRecord> {
  const parsed = ApprovalDecisionInputSchema.safeParse({
    id: params.id,
    decision: params.decision,
    note: params.note,
  });
  if (!parsed.success) {
    throw new ApprovalValidationError(
      parsed.error.issues[0]?.message || "Invalid approval decision.",
    );
  }

  const sql = await resolveSql(sqlOverride);
  const note = parsed.data.note ? redactSecrets(parsed.data.note).slice(0, 1000) : null;

  const updated = await sql.query<RawApprovalRow>(
    `update ide_approval_requests
     set status = $3,
         decision_note = $4,
         decided_at = now()
     where id = $1 and user_id = $2 and status = 'pending'
     returning *`,
    [parsed.data.id, params.userId, parsed.data.decision, note],
  );

  if (updated[0]) {
    return toApprovalRecord(updated[0]);
  }

  const existing = await getApprovalRequest(parsed.data.id, params.userId, sql);
  if (!existing) {
    throw new ApprovalNotFoundError();
  }
  throw new ApprovalConflictError(`Approval request is already ${existing.status}.`);
}

/**
 * Fail-closed verification that an approval exists for `userId`, has `status === 'approved'`,
 * matches the expected `artifactHash` (and `source` if provided).
 */
export async function requireApprovedArtifact(
  params: {
    id?: string | null;
    approvalId?: string | null;
    userId: string;
    artifactHash: string;
    source?: ApprovalSource;
  },
  sqlOverride?: SqlClient,
): Promise<ApprovalRecord> {
  const targetId = (params.id ?? params.approvalId ?? "").trim();
  if (!targetId) {
    throw new ApprovalDeniedError("Approval ID is required before executing this action.");
  }
  if (!params.artifactHash.trim()) {
    throw new ApprovalDeniedError("Artifact hash is required for approval verification.");
  }

  const record = await getApprovalRequest(targetId, params.userId, sqlOverride);
  if (!record) {
    throw new ApprovalNotFoundError("Approval request not found for this user.");
  }
  if (params.source && record.source !== params.source) {
    throw new ApprovalDeniedError(
      `Approval source mismatch: expected ${params.source}, got ${record.source}.`,
    );
  }
  if (record.status !== "approved") {
    throw new ApprovalDeniedError(
      `Action blocked: approval status is '${record.status}', expected 'approved'.`,
    );
  }
  if (!safeHashMatch(record.artifactHash, params.artifactHash)) {
    throw new ApprovalDeniedError(
      "Action blocked: approval artifact hash does not match the requested operation.",
    );
  }
  return record;
}
