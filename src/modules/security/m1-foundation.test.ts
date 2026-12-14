import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import type { SqlClient } from "../projects/projects.server.ts";
import {
  ApprovalConflictError,
  ApprovalDeniedError,
  ApprovalNotFoundError,
  computeApprovalArtifactHash,
  createApprovalRequest,
  decideApprovalRequest,
  getApprovalRequest,
  listApprovalRequests,
  requireApprovedArtifact,
} from "./approvals.server.ts";
import { redactSecrets } from "./redact.ts";
import {
  decryptSecret,
  decryptVaultJson,
  encryptSecret,
  encryptVaultJson,
  getVaultBackendInfo,
  signOAuthState,
  verifyOAuthState,
} from "./vault.server.ts";
import { getConfiguredAuthProviders, getSystemInfrastructureStatus } from "../system/status.server.ts";

async function createMigratedPglite(): Promise<{ pg: PGlite; sql: SqlClient }> {
  const pg = new PGlite();
  await pg.waitReady;
  const migrationsDir = join(process.cwd(), "migrations");
  const files = readdirSync(migrationsDir)
    .filter((name) => name.endsWith(".sql"))
    .sort((a, b) => a.localeCompare(b));
  for (const file of files) {
    const sqlText = readFileSync(join(migrationsDir, file), "utf8");
    await pg.exec(sqlText);
  }
  const sql: SqlClient = {
    async query<T = Record<string, unknown>>(text: string, params: unknown[] = []) {
      const res = await pg.query<T>(text, params);
      return res.rows;
    },
  };
  return { pg, sql };
}

test("migrations/0007_thryvexa_v2.sql applies cleanly and is idempotent", async () => {
  const { pg, sql } = await createMigratedPglite();
  try {
    // Re-run 0007_thryvexa_v2.sql to verify idempotency
    const v2Sql = readFileSync(join(process.cwd(), "migrations", "0007_thryvexa_v2.sql"), "utf8");
    await pg.exec(v2Sql);

    const tables = await sql.query<{ table_name: string }>(
      `select table_name from information_schema.tables
       where table_schema = 'public'
       order by table_name`,
    );
    const names = new Set(tables.map((t) => t.table_name));
    assert.ok(names.has("ide_mcp_servers"));
    assert.ok(names.has("ide_skills"));
    assert.ok(names.has("ide_approval_requests"));
    assert.ok(names.has("ide_deployments"));
    assert.ok(names.has("ide_project_env_vars"));

    const taskCols = await sql.query<{ column_name: string }>(
      `select column_name from information_schema.columns where table_name = 'ide_tasks'`,
    );
    assert.ok(taskCols.some((c) => c.column_name === "model_id"));

    const agentCols = await sql.query<{ column_name: string }>(
      `select column_name from information_schema.columns where table_name = 'ide_agents'`,
    );
    const agentColNames = new Set(agentCols.map((c) => c.column_name));
    assert.ok(agentColNames.has("agents_rules"));
    assert.ok(agentColNames.has("skill_slugs_json"));
    assert.ok(agentColNames.has("mcp_server_ids_json"));
    assert.ok(agentColNames.has("capability_permissions_json"));
  } finally {
    await pg.close();
  }
});

test("vault.server.ts supports v2 AES-256-GCM envelopes, v1 compatibility, tamper rejection, and backend precedence", () => {
  const prevVault = process.env.THRYVEXA_VAULT_SECRET;
  const prevBackend = process.env.THRYVEXA_VAULT_BACKEND;
  const prevAuth = process.env.BETTER_AUTH_SECRET;
  const prevPgliteMemory = process.env.PGLITE_MEMORY;

  try {
    delete process.env.THRYVEXA_VAULT_SECRET;
    delete process.env.THRYVEXA_VAULT_BACKEND;
    delete process.env.BETTER_AUTH_SECRET;
    process.env.PGLITE_MEMORY = "1";

    const ephemeralInfo = getVaultBackendInfo();
    assert.equal(ephemeralInfo.algorithm, "aes-256-gcm");
    assert.equal(ephemeralInfo.mode, "ephemeral");

    delete process.env.PGLITE_MEMORY;
    if (!process.env.NODE_TEST_CONTEXT) {
      assert.equal(getVaultBackendInfo().mode, "local-keyfile");
    }

    process.env.BETTER_AUTH_SECRET = "better-auth-test-secret-0123456789";
    assert.equal(getVaultBackendInfo().mode, "env-secret");

    process.env.THRYVEXA_VAULT_SECRET = "thryvexa-vault-test-secret-0123456789";
    process.env.THRYVEXA_VAULT_BACKEND = "os-keychain";
    assert.equal(getVaultBackendInfo().mode, "os-keychain");

    const v2Cipher = encryptSecret("super-secret-api-token-123");
    assert.ok(v2Cipher.startsWith("v2:"));
    assert.equal(v2Cipher.slice(3).split(".").length, 3);
    assert.equal(decryptSecret(v2Cipher), "super-secret-api-token-123");

    // Tampering fails closed
    const tampered = `${v2Cipher.slice(0, -1)}${v2Cipher.endsWith("A") ? "B" : "A"}`;
    assert.equal(decryptSecret(tampered), null);

    // v1 JSON compatibility
    const v1Cipher = encryptVaultJson({ token: "ghp_1234567890abcdef", nested: { ok: true } });
    assert.ok(v1Cipher.startsWith("v1:"));
    assert.deepEqual(decryptVaultJson(v1Cipher), {
      token: "ghp_1234567890abcdef",
      nested: { ok: true },
    });

    // OAuth state HMAC
    const signed = signOAuthState({ userId: "u1", nonce: "abc" });
    assert.deepEqual(verifyOAuthState(signed), { userId: "u1", nonce: "abc" });
    assert.equal(verifyOAuthState(`${signed}x`), null);
  } finally {
    if (prevVault === undefined) delete process.env.THRYVEXA_VAULT_SECRET;
    else process.env.THRYVEXA_VAULT_SECRET = prevVault;
    if (prevBackend === undefined) delete process.env.THRYVEXA_VAULT_BACKEND;
    else process.env.THRYVEXA_VAULT_BACKEND = prevBackend;
    if (prevAuth === undefined) delete process.env.BETTER_AUTH_SECRET;
    else process.env.BETTER_AUTH_SECRET = prevAuth;
    if (prevPgliteMemory === undefined) delete process.env.PGLITE_MEMORY;
    else process.env.PGLITE_MEMORY = prevPgliteMemory;
  }
});

test("redactSecrets scrubs v1/v2 vault envelopes and plugin/provider credentials", () => {
  const sample = [
    "vault1=v1:ivpart123456.tagpart123456.datapart123456",
    "vault2=v2:ivpart123456.tagpart123456.datapart123456",
    "slack=xoxb-1234567890-1234567890-abcdef123456",
    "hook=https://hooks.slack.com/services/T00000000/B00000000/XXXXXXXXXXXXXXXXXXXX",
    "meta=EAA1234567890abcdefghij1234567890",
    "smtp=smtps://mailer:superSecretPass@smtp.example.com:465",
    "imap=imaps://inbox:imapSecretPass@imap.example.com:993",
  ].join(" ");
  const scrubbed = redactSecrets(sample);
  assert.ok(!scrubbed.includes("datapart123456"));
  assert.ok(!scrubbed.includes("xoxb-"));
  assert.ok(!scrubbed.includes("XXXXXXXXXXXXXXXXXXXX"));
  assert.ok(!scrubbed.includes("EAA1234567890"));
  assert.ok(!scrubbed.includes("superSecretPass"));
  assert.ok(!scrubbed.includes("imapSecretPass"));
});

test("approvals.server.ts enforces fail-closed HITL approvals in PGLite", async () => {
  const { pg, sql } = await createMigratedPglite();
  try {
    const hash = computeApprovalArtifactHash({ command: "npm publish", cwd: "." });
    const created = await createApprovalRequest(
      {
        userId: "user-alpha",
        projectId: "proj-1",
        source: "terminal",
        runId: "run-1",
        actionType: "command_execution",
        authorityLevel: 4,
        target: "npm publish",
        payloadPreview: "token=xoxb-1234567890-1234567890-abcdef123456",
        artifactHash: hash,
      },
      sql,
    );

    assert.equal(created.status, "pending");
    assert.ok(!created.payloadPreview.includes("xoxb-"));

    const listed = await listApprovalRequests("user-alpha", { status: "pending" }, sql);
    assert.equal(listed.length, 1);
    assert.equal(listed[0].id, created.id);

    // Other user cannot see or verify it
    assert.equal(await getApprovalRequest(created.id, "user-beta", sql), null);
    await assert.rejects(
      () =>
        requireApprovedArtifact(
          { id: created.id, userId: "user-beta", artifactHash: hash, source: "terminal" },
          sql,
        ),
      ApprovalNotFoundError,
    );

    // Pending approval fails closed
    await assert.rejects(
      () =>
        requireApprovedArtifact(
          { id: created.id, userId: "user-alpha", artifactHash: hash, source: "terminal" },
          sql,
        ),
      ApprovalDeniedError,
    );

    // Approve it
    const approved = await decideApprovalRequest(
      { id: created.id, userId: "user-alpha", decision: "approved", note: "Looks safe" },
      sql,
    );
    assert.equal(approved.status, "approved");

    // Re-deciding fails with conflict
    await assert.rejects(
      () =>
        decideApprovalRequest(
          { id: created.id, userId: "user-alpha", decision: "denied" },
          sql,
        ),
      ApprovalConflictError,
    );

    // Mismatched hash fails closed
    await assert.rejects(
      () =>
        requireApprovedArtifact(
          { id: created.id, userId: "user-alpha", artifactHash: "wrong-hash", source: "terminal" },
          sql,
        ),
      ApprovalDeniedError,
    );

    // Mismatched source fails closed
    await assert.rejects(
      () =>
        requireApprovedArtifact(
          { id: created.id, userId: "user-alpha", artifactHash: hash, source: "deploy" },
          sql,
        ),
      ApprovalDeniedError,
    );

    // Exact match passes
    const verified = await requireApprovedArtifact(
      { id: created.id, userId: "user-alpha", artifactHash: hash, source: "terminal" },
      sql,
    );
    assert.equal(verified.id, created.id);
    assert.equal(verified.status, "approved");
  } finally {
    await pg.close();
  }
});

test("status.server.ts reflects authProviders env flags and THRYVEXA model-gateway naming", async () => {
  const { pg, sql } = await createMigratedPglite();
  const prevGid = process.env.GOOGLE_CLIENT_ID;
  const prevGsec = process.env.GOOGLE_CLIENT_SECRET;
  const prevGhid = process.env.GITHUB_CLIENT_ID;
  const prevGhsec = process.env.GITHUB_CLIENT_SECRET;

  try {
    process.env.GOOGLE_CLIENT_ID = "g-id";
    process.env.GOOGLE_CLIENT_SECRET = "g-sec";
    delete process.env.GITHUB_CLIENT_ID;
    delete process.env.GITHUB_CLIENT_SECRET;

    assert.deepEqual(getConfiguredAuthProviders(), { google: true, github: false });

    const status = await getSystemInfrastructureStatus({
      workspaceRoot: process.cwd(),
      sqlOverride: sql,
    });
    assert.deepEqual(status.authProviders, { google: true, github: false });
    assert.deepEqual(status.environmentSummary.authProviders, { google: true, github: false });
    const serialized = JSON.stringify(status);
    assert.ok(!/cortex/i.test(serialized));
    assert.ok(!/NEXUS IDE/i.test(serialized));
  } finally {
    if (prevGid === undefined) delete process.env.GOOGLE_CLIENT_ID;
    else process.env.GOOGLE_CLIENT_ID = prevGid;
    if (prevGsec === undefined) delete process.env.GOOGLE_CLIENT_SECRET;
    else process.env.GOOGLE_CLIENT_SECRET = prevGsec;
    if (prevGhid === undefined) delete process.env.GITHUB_CLIENT_ID;
    else process.env.GITHUB_CLIENT_ID = prevGhid;
    if (prevGhsec === undefined) delete process.env.GITHUB_CLIENT_SECRET;
    else process.env.GITHUB_CLIENT_SECRET = prevGhsec;
    await pg.close();
  }
});
