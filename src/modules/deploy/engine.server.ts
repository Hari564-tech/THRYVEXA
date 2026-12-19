import { randomUUID } from "node:crypto";
import { getHeadCommitShaForDeploy } from "../git/git.server.ts";
import { ensureProjectUserProfile, getProjectForUser, type SqlClient } from "../projects/projects.server.ts";
import {
  computeApprovalArtifactHash,
  createApprovalRequest,
  requireApprovedArtifact,
} from "../security/approvals.server.ts";
import { maskApiKey, redactSecrets } from "../security/redact.ts";
import { decryptSecret, encryptSecret } from "../security/vault.server.ts";
import {
  DeploymentEnvironmentSchema,
  DeploymentTargetSchema,
  type DeploymentEnvironment,
  type DeploymentRecord,
  type DeploymentStatus,
  type DeploymentTarget,
  type ProjectEnvVarSummary,
} from "../shared/contracts.ts";
import { deployToCloudflare } from "./providers/cloudflare.server.ts";
import { deployToDocker, type DockerDeployOptions } from "./providers/docker.server.ts";
import { deployToGitHub } from "./providers/github.server.ts";
import { deployToNetlify } from "./providers/netlify.server.ts";
import { deployToVercel, type ProviderDeployResult } from "./providers/vercel.server.ts";

export class DeployValidationError extends Error {
  readonly status = 400;
  constructor(message: string) {
    super(message);
    this.name = "DeployValidationError";
  }
}

export class DeployApprovalRequiredError extends Error {
  readonly status = 409;
  readonly approvalId: string;
  readonly artifactHash: string;
  readonly deployment: DeploymentRecord;

  constructor(
    message: string,
    approvalId: string,
    artifactHash: string,
    deployment: DeploymentRecord,
  ) {
    super(message);
    this.name = "DeployApprovalRequiredError";
    this.approvalId = approvalId;
    this.artifactHash = artifactHash;
    this.deployment = deployment;
  }
}

export interface ExecuteDeploymentInput {
  userId: string;
  projectId: string;
  workspaceRoot: string;
  target: DeploymentTarget;
  environment: DeploymentEnvironment;
  projectName?: string;
  siteId?: string;
  accountId?: string;
  teamId?: string;
  imageName?: string;
  imageTag?: string;
  pushDocker?: boolean;
  dryRun?: boolean;
  githubOwner?: string;
  githubRepo?: string;
  owner?: string;
  repo?: string;
  workflowId?: string;
  branch?: string;
  pushChanges?: boolean;
  token?: string;
  apiBaseUrl?: string;
  approvalId?: string | null;
  runId?: string | null;
  fetchImpl?: typeof fetch;
  execCommand?: DockerDeployOptions["execCommand"];
}

interface RawDeploymentRow {
  id: string;
  user_id: string;
  project_id: string;
  target: DeploymentTarget;
  environment: DeploymentEnvironment;
  status: DeploymentStatus;
  deployment_url: string | null;
  external_id: string | null;
  commit_sha: string | null;
  build_logs: string;
  env_keys_json: string;
  error: string | null;
  created_at: unknown;
  updated_at: unknown;
}

interface RawEnvVarRow {
  id: string;
  user_id: string;
  project_id: string;
  target: DeploymentTarget;
  environment: DeploymentEnvironment;
  env_key: string;
  encrypted_value: string;
  created_at: unknown;
  updated_at: unknown;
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

function parseJsonStringArray(raw: string | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function toDeploymentRecord(row: RawDeploymentRow): DeploymentRecord {
  return {
    id: row.id,
    userId: row.user_id,
    projectId: row.project_id,
    target: row.target,
    environment: row.environment,
    status: row.status,
    deploymentUrl: row.deployment_url ?? null,
    externalId: row.external_id ?? null,
    commitSha: row.commit_sha ?? null,
    buildLogs: redactSecrets(row.build_logs ?? ""),
    envKeys: parseJsonStringArray(row.env_keys_json),
    error: row.error ? redactSecrets(row.error) : null,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function toEnvVarSummary(row: RawEnvVarRow): ProjectEnvVarSummary {
  const decrypted = decryptSecret(row.encrypted_value);
  return {
    id: row.id,
    projectId: row.project_id,
    target: row.target,
    environment: row.environment,
    envKey: row.env_key,
    maskedValue: decrypted ? maskApiKey(decrypted) : "••••",
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,159}$/;

export async function upsertProjectEnvVar(
  input: {
    userId: string;
    projectId: string;
    target: DeploymentTarget;
    environment: DeploymentEnvironment;
    envKey: string;
    value: string;
  },
  sqlOverride?: SqlClient,
): Promise<ProjectEnvVarSummary> {
  const targetParsed = DeploymentTargetSchema.safeParse(input.target);
  const envParsed = DeploymentEnvironmentSchema.safeParse(input.environment);
  if (!targetParsed.success) throw new DeployValidationError("Invalid deployment target.");
  if (!envParsed.success) throw new DeployValidationError("Invalid deployment environment.");
  const key = input.envKey.trim();
  if (!ENV_KEY_RE.test(key)) {
    throw new DeployValidationError(
      "Environment variable key must start with a letter or underscore and contain only letters, digits, and underscores.",
    );
  }
  if (typeof input.value !== "string" || input.value.length === 0) {
    throw new DeployValidationError("Environment variable value cannot be empty.");
  }

  const sql = await resolveSql(sqlOverride);
  await ensureProjectUserProfile(sql, { id: input.userId });
  await getProjectForUser(input.userId, input.projectId, sql);

  const encryptedValue = encryptSecret(input.value);
  const id = `env_${randomUUID()}`;
  const rows = await sql.query<RawEnvVarRow>(
    `insert into ide_project_env_vars (id, user_id, project_id, target, environment, env_key, encrypted_value)
     values ($1, $2, $3, $4, $5, $6, $7)
     on conflict (user_id, project_id, target, environment, env_key)
     do update set
       encrypted_value = excluded.encrypted_value,
       updated_at = now()
     returning *`,
    [id, input.userId, input.projectId, targetParsed.data, envParsed.data, key, encryptedValue],
  );
  return toEnvVarSummary(rows[0]);
}

export async function listProjectEnvVars(
  params: {
    userId: string;
    projectId: string;
    target?: DeploymentTarget;
    environment?: DeploymentEnvironment;
  },
  sqlOverride?: SqlClient,
): Promise<ProjectEnvVarSummary[]> {
  const sql = await resolveSql(sqlOverride);
  await getProjectForUser(params.userId, params.projectId, sql);

  const clauses = ["user_id = $1", "project_id = $2"];
  const args: unknown[] = [params.userId, params.projectId];
  if (params.target) {
    args.push(params.target);
    clauses.push(`target = $${args.length}`);
  }
  if (params.environment) {
    args.push(params.environment);
    clauses.push(`environment = $${args.length}`);
  }

  const rows = await sql.query<RawEnvVarRow>(
    `select * from ide_project_env_vars
     where ${clauses.join(" and ")}
     order by target asc, environment asc, env_key asc`,
    args,
  );
  return rows.map(toEnvVarSummary);
}

export async function deleteProjectEnvVar(
  params: {
    userId: string;
    projectId: string;
    target: DeploymentTarget;
    environment: DeploymentEnvironment;
    envKey: string;
  },
  sqlOverride?: SqlClient,
): Promise<{ deleted: boolean; envKey: string }> {
  const sql = await resolveSql(sqlOverride);
  await getProjectForUser(params.userId, params.projectId, sql);

  const rows = await sql.query<{ id: string }>(
    `delete from ide_project_env_vars
     where user_id = $1 and project_id = $2 and target = $3 and environment = $4 and env_key = $5
     returning id`,
    [params.userId, params.projectId, params.target, params.environment, params.envKey.trim()],
  );
  return { deleted: rows.length > 0, envKey: params.envKey.trim() };
}

export async function getDecryptedProjectEnvMap(
  params: {
    userId: string;
    projectId: string;
    target: DeploymentTarget;
    environment: DeploymentEnvironment;
  },
  sqlOverride?: SqlClient,
): Promise<Record<string, string>> {
  const sql = await resolveSql(sqlOverride);
  const rows = await sql.query<RawEnvVarRow>(
    `select * from ide_project_env_vars
     where user_id = $1 and project_id = $2 and target = $3 and environment = $4`,
    [params.userId, params.projectId, params.target, params.environment],
  );
  const out: Record<string, string> = {};
  for (const row of rows) {
    const val = decryptSecret(row.encrypted_value);
    if (val !== null) {
      out[row.env_key] = val;
    }
  }
  return out;
}

export function computeDeploymentArtifactHash(input: {
  projectId: string;
  target: DeploymentTarget;
  environment: DeploymentEnvironment;
  projectName?: string;
  siteId?: string;
  accountId?: string;
  imageName?: string;
  githubOwner?: string;
  githubRepo?: string;
}): string {
  return computeApprovalArtifactHash({
    projectId: input.projectId,
    target: input.target,
    environment: input.environment,
    projectName: input.projectName?.trim() || null,
    siteId: input.siteId?.trim() || null,
    accountId: input.accountId?.trim() || null,
    imageName: input.imageName?.trim() || null,
    githubOwner: input.githubOwner?.trim() || null,
    githubRepo: input.githubRepo?.trim() || null,
  });
}

export async function listDeployments(
  userId: string,
  projectId?: string,
  limit = 25,
  sqlOverride?: SqlClient,
): Promise<DeploymentRecord[]> {
  const sql = await resolveSql(sqlOverride);
  const safeLimit = Math.min(Math.max(Number(limit) || 25, 1), 100);
  if (projectId?.trim()) {
    const rows = await sql.query<RawDeploymentRow>(
      `select * from ide_deployments
       where user_id = $1 and project_id = $2
       order by created_at desc
       limit $3`,
      [userId, projectId.trim(), safeLimit],
    );
    return rows.map(toDeploymentRecord);
  }
  const rows = await sql.query<RawDeploymentRow>(
    `select * from ide_deployments
     where user_id = $1
     order by created_at desc
     limit $2`,
    [userId, safeLimit],
  );
  return rows.map(toDeploymentRecord);
}

export async function getDeployment(
  id: string,
  userId: string,
  sqlOverride?: SqlClient,
): Promise<DeploymentRecord | null> {
  const sql = await resolveSql(sqlOverride);
  const rows = await sql.query<RawDeploymentRow>(
    `select * from ide_deployments where id = $1 and user_id = $2 limit 1`,
    [id.trim(), userId],
  );
  return rows[0] ? toDeploymentRecord(rows[0]) : null;
}

export async function executeDeployment(
  rawInput: ExecuteDeploymentInput,
  sqlOverride?: SqlClient,
): Promise<DeploymentRecord> {
  const targetParsed = DeploymentTargetSchema.safeParse(rawInput.target);
  const envParsed = DeploymentEnvironmentSchema.safeParse(rawInput.environment);
  if (!targetParsed.success) throw new DeployValidationError("Unsupported deployment target.");
  if (!envParsed.success) throw new DeployValidationError("Unsupported deployment environment.");

  const target = targetParsed.data;
  const environment = envParsed.data;
  const sql = await resolveSql(sqlOverride);
  await ensureProjectUserProfile(sql, { id: rawInput.userId });
  const project = await getProjectForUser(rawInput.userId, rawInput.projectId, sql);

  const envMap = await getDecryptedProjectEnvMap(
    { userId: rawInput.userId, projectId: project.id, target, environment },
    sql,
  );
  const envKeys = Object.keys(envMap);
  const commitSha = await getHeadCommitShaForDeploy(rawInput.workspaceRoot).catch(() => null);

  const artifactHash = computeDeploymentArtifactHash({
    projectId: project.id,
    target,
    environment,
    projectName: rawInput.projectName,
    siteId: rawInput.siteId,
    accountId: rawInput.accountId,
    imageName: rawInput.imageName,
    githubOwner: rawInput.githubOwner,
    githubRepo: rawInput.githubRepo,
  });

  if (environment === "production") {
    if (rawInput.approvalId?.trim()) {
      await requireApprovedArtifact(
        {
          approvalId: rawInput.approvalId.trim(),
          userId: rawInput.userId,
          artifactHash,
          source: "deploy",
        },
        sql,
      );
    } else {
      const pendingId = `dep_${randomUUID()}`;
      const pendingRows = await sql.query<RawDeploymentRow>(
        `insert into ide_deployments (
           id, user_id, project_id, target, environment, status, commit_sha, build_logs, env_keys_json
         ) values ($1, $2, $3, $4, $5, 'pending_approval', $6, $7, $8)
         returning *`,
        [
          pendingId,
          rawInput.userId,
          project.id,
          target,
          environment,
          commitSha,
          `[${target}] Production deployment awaiting HITL approval.`,
          JSON.stringify(envKeys),
        ],
      );
      const approval = await createApprovalRequest(
        {
          userId: rawInput.userId,
          projectId: project.id,
          source: "deploy",
          runId: rawInput.runId ?? null,
          actionType: "deployment",
          authorityLevel: 4,
          target: `${target}:${environment}`,
          payloadPreview: `project=${project.name}\ntarget=${target}\nenvironment=production\nenvKeys=${envKeys.join(",") || "(none)"}`,
          artifactHash,
        },
        sql,
      );
      throw new DeployApprovalRequiredError(
        `Production deployment to ${target} requires explicit human approval.`,
        approval.id,
        artifactHash,
        toDeploymentRecord(pendingRows[0]),
      );
    }
  }

  const deployId = `dep_${randomUUID()}`;
  await sql.query(
    `insert into ide_deployments (
       id, user_id, project_id, target, environment, status, commit_sha, build_logs, env_keys_json
     ) values ($1, $2, $3, $4, $5, 'building', $6, $7, $8)`,
    [
      deployId,
      rawInput.userId,
      project.id,
      target,
      environment,
      commitSha,
      `[${target}] Starting ${environment} deployment...`,
      JSON.stringify(envKeys),
    ],
  );

  let result: ProviderDeployResult;
  try {
    if (target === "vercel") {
      const token =
        rawInput.token?.trim() ||
        envMap.VERCEL_TOKEN ||
        process.env.VERCEL_TOKEN?.trim() ||
        "";
      result = await deployToVercel({
        workspaceRoot: rawInput.workspaceRoot,
        projectName: rawInput.projectName?.trim() || project.name.toLowerCase().replace(/[^a-z0-9-]/g, "-") || "thryvexa-app",
        projectId: envMap.VERCEL_PROJECT_ID,
        environment,
        token,
        teamId: rawInput.teamId?.trim() || envMap.VERCEL_TEAM_ID,
        envVars: envMap,
        apiBaseUrl: rawInput.apiBaseUrl,
        fetchImpl: rawInput.fetchImpl,
      });
    } else if (target === "netlify") {
      const token =
        rawInput.token?.trim() ||
        envMap.NETLIFY_AUTH_TOKEN ||
        process.env.NETLIFY_AUTH_TOKEN?.trim() ||
        "";
      result = await deployToNetlify({
        workspaceRoot: rawInput.workspaceRoot,
        siteId: rawInput.siteId?.trim() || envMap.NETLIFY_SITE_ID || "",
        environment,
        token,
        apiBaseUrl: rawInput.apiBaseUrl,
        fetchImpl: rawInput.fetchImpl,
      });
    } else if (target === "cloudflare") {
      const token =
        rawInput.token?.trim() ||
        envMap.CLOUDFLARE_API_TOKEN ||
        process.env.CLOUDFLARE_API_TOKEN?.trim() ||
        "";
      result = await deployToCloudflare({
        workspaceRoot: rawInput.workspaceRoot,
        projectName: rawInput.projectName?.trim() || project.name.toLowerCase().replace(/[^a-z0-9-]/g, "-") || "thryvexa-app",
        accountId: rawInput.accountId?.trim() || envMap.CLOUDFLARE_ACCOUNT_ID || process.env.CLOUDFLARE_ACCOUNT_ID?.trim() || "",
        token,
        environment,
        branch: rawInput.branch,
        apiBaseUrl: rawInput.apiBaseUrl,
        fetchImpl: rawInput.fetchImpl,
      });
    } else if (target === "docker") {
      result = await deployToDocker({
        workspaceRoot: rawInput.workspaceRoot,
        imageName:
          rawInput.imageName?.trim() ||
          project.name.toLowerCase().replace(/[^a-z0-9._/-]/g, "-") ||
          "thryvexa-app",
        tag: rawInput.imageTag?.trim() || (environment === "production" ? "prod" : "preview"),
        push: Boolean(rawInput.pushDocker),
        dryRun: Boolean(rawInput.dryRun),
        execCommand: rawInput.execCommand,
      });
    } else {
      const token =
        rawInput.token?.trim() ||
        envMap.GITHUB_TOKEN ||
        process.env.GITHUB_TOKEN?.trim() ||
        "";
      result = await deployToGitHub({
        workspaceRoot: rawInput.workspaceRoot,
        owner: rawInput.githubOwner?.trim() || rawInput.owner?.trim() || envMap.GITHUB_OWNER || "",
        repo: rawInput.githubRepo?.trim() || rawInput.repo?.trim() || envMap.GITHUB_REPO || project.name,
        branch: rawInput.branch || project.defaultBranch || "main",
        workflowId: rawInput.workflowId?.trim(),
        token,
        environment,
        pushChanges: Boolean(rawInput.pushChanges),
        approved: environment === "production" || Boolean(rawInput.approvalId),
        apiBaseUrl: rawInput.apiBaseUrl,
        fetchImpl: rawInput.fetchImpl,
      });
    }
  } catch (err) {
    result = {
      ok: false,
      externalId: null,
      deploymentUrl: null,
      logs: [`[${target}] Unexpected error: ${redactSecrets(err instanceof Error ? err.message : "Deployment error.")}`],
      error: redactSecrets(err instanceof Error ? err.message : "Deployment error."),
    };
  }

  const finalStatus: DeploymentStatus = result.ok ? "succeeded" : "failed";
  const safeLogs = redactSecrets(result.logs.join("\n"));
  const safeErr = result.error ? redactSecrets(result.error) : null;

  const updated = await sql.query<RawDeploymentRow>(
    `update ide_deployments
     set status = $2,
         deployment_url = $3,
         external_id = $4,
         commit_sha = coalesce($5, commit_sha),
         build_logs = $6,
         error = $7,
         updated_at = now()
     where id = $1
     returning *`,
    [
      deployId,
      finalStatus,
      result.deploymentUrl,
      result.externalId,
      result.commitSha ?? null,
      safeLogs,
      safeErr,
    ],
  );

  return toDeploymentRecord(updated[0]);
}
