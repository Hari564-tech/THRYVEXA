import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { DIRECT_OAUTH_PROVIDERS, GROK_PROVIDERS } from "../../lib/auth/providers.ts";
import {
  ApprovalConflictError,
  ApprovalDeniedError,
  ApprovalNotFoundError,
  ApprovalValidationError,
  computeApprovalArtifactHash,
  createApprovalRequest,
  decideApprovalRequest,
  getApprovalRequest,
  listApprovalRequests,
  requireApprovedArtifact,
} from "../../modules/security/approvals.server.ts";
import { maskApiKey, redactSecrets, redactUnknown } from "../../modules/security/redact.ts";
import {
  decryptSecret,
  decryptVaultJson,
  encryptSecret,
  encryptVaultJson,
  getVaultBackendInfo,
  signOAuthState,
  verifyOAuthState,
} from "../../modules/security/vault.server.ts";
import { getConfiguredAuthProviders, getSystemInfrastructureStatus } from "../../modules/system/status.server.ts";
import { createAcceptancePglite, withEnv } from "./helpers/pglite-harness.ts";

test("M1-01: migrations/0007_thryvexa_v2.sql applies cleanly on PGlite with all tables, columns, indexes, and constraints", async (t) => {
  const { pg, sql } = await createAcceptancePglite();
  t.after(async () => {
    await pg.close();
  });

  // Idempotency check
  const v2Sql = readFileSync(join(process.cwd(), "migrations", "0007_thryvexa_v2.sql"), "utf8");
  await pg.exec(v2Sql);

  const tables = await sql.query<{ table_name: string }>(
    `select table_name from information_schema.tables where table_schema = 'public'`,
  );
  const tableSet = new Set(tables.map((r) => r.table_name));
  for (const requiredTable of [
    "ide_mcp_servers",
    "ide_skills",
    "ide_approval_requests",
    "ide_deployments",
    "ide_project_env_vars",
  ]) {
    assert.ok(tableSet.has(requiredTable), `Expected table ${requiredTable}`);
  }

  const mcpCols = await sql.query<{ column_name: string }>(
    `select column_name from information_schema.columns where table_name = 'ide_mcp_servers'`,
  );
  const mcpColSet = new Set(mcpCols.map((c) => c.column_name));
  for (const col of [
    "id",
    "user_id",
    "name",
    "transport",
    "command",
    "args_json",
    "url",
    "allow_localhost",
    "encrypted_headers",
    "encrypted_env",
    "enabled",
    "allowed_tools_json",
    "approval_policy",
    "last_status",
    "last_error",
  ]) {
    assert.ok(mcpColSet.has(col), `Expected ide_mcp_servers.${col}`);
  }

  const taskCols = await sql.query<{ column_name: string }>(
    `select column_name from information_schema.columns where table_name = 'ide_tasks'`,
  );
  assert.ok(taskCols.some((c) => c.column_name === "model_id"), "Expected ide_tasks.model_id");

  const agentCols = await sql.query<{ column_name: string }>(
    `select column_name from information_schema.columns where table_name = 'ide_agents'`,
  );
  const agentColSet = new Set(agentCols.map((c) => c.column_name));
  for (const col of [
    "agents_rules",
    "skill_slugs_json",
    "mcp_server_ids_json",
    "capability_permissions_json",
  ]) {
    assert.ok(agentColSet.has(col), `Expected ide_agents.${col}`);
  }

  const versionCols = await sql.query<{ column_name: string }>(
    `select column_name from information_schema.columns where table_name = 'ide_agent_versions'`,
  );
  const versionColSet = new Set(versionCols.map((c) => c.column_name));
  for (const col of [
    "temperature",
    "max_tokens",
    "agents_rules",
    "skill_slugs_json",
    "mcp_server_ids_json",
  ]) {
    assert.ok(versionColSet.has(col), `Expected ide_agent_versions.${col}`);
  }

  // Enforce CHECK constraints
  await assert.rejects(() =>
    sql.query(
      `insert into ide_mcp_servers (id, user_id, name, transport) values ('m1', 'u1', 'bad', 'websocket')`,
    ),
  );
  await assert.rejects(() =>
    sql.query(
      `insert into ide_mcp_servers (id, user_id, name, transport, approval_policy) values ('m2', 'u1', 'bad', 'stdio', 'yolo')`,
    ),
  );
  await assert.rejects(() =>
    sql.query(
      `insert into ide_approval_requests (id, user_id, source, action_type, authority_level, target, artifact_hash)
       values ('a1', 'u1', 'invalid_src', 'act', 3, 'tgt', 'hash')`,
    ),
  );
  await assert.rejects(() =>
    sql.query(
      `insert into ide_deployments (id, user_id, project_id, target, environment, status)
       values ('d1', 'u1', 'p1', 'heroku', 'preview', 'building')`,
    ),
  );

  // Enforce unique index on ide_skills ((coalesce(user_id, '__global__')), slug)
  await sql.query(
    `insert into ide_skills (id, user_id, slug, name, category, source_type, source_path, manifest_json)
     values ('s1', null, 'ui-ux-precision', 'UI/UX', 'ui-ux', 'bundled', 'skills/ui-ux-precision/SKILL.md', '{}')`,
  );
  await assert.rejects(() =>
    sql.query(
      `insert into ide_skills (id, user_id, slug, name, category, source_type, source_path, manifest_json)
       values ('s2', null, 'ui-ux-precision', 'UI/UX Dup', 'ui-ux', 'bundled', 'skills/ui-ux-precision/SKILL.md', '{}')`,
    ),
  );

  // Enforce unique index on ide_project_env_vars
  await sql.query(
    `insert into ide_project_env_vars (id, user_id, project_id, target, environment, env_key, encrypted_value)
     values ('e1', 'u1', 'p1', 'vercel', 'production', 'API_KEY', 'v2:enc')`,
  );
  await assert.rejects(() =>
    sql.query(
      `insert into ide_project_env_vars (id, user_id, project_id, target, environment, env_key, encrypted_value)
       values ('e2', 'u1', 'p1', 'vercel', 'production', 'API_KEY', 'v2:enc2')`,
    ),
  );
});

test("M1-02: vault.server.ts supports v2 AES-256-GCM secrets, v1/v2 JSON, OAuth HMAC state, and backend modes", async () => {
  await withEnv(
    {
      THRYVEXA_VAULT_SECRET: undefined,
      THRYVEXA_VAULT_BACKEND: undefined,
      BETTER_AUTH_SECRET: undefined,
      PGLITE_MEMORY: "1",
    },
    () => {
      const info = getVaultBackendInfo();
      assert.equal(info.algorithm, "aes-256-gcm");
      assert.equal(info.mode, "ephemeral");
    },
  );

  await withEnv(
    {
      THRYVEXA_VAULT_SECRET: undefined,
      THRYVEXA_VAULT_BACKEND: undefined,
      BETTER_AUTH_SECRET: "acceptance-auth-secret-0123456789abcdef",
    },
    () => {
      assert.deepEqual(getVaultBackendInfo(), { mode: "env-secret", algorithm: "aes-256-gcm" });
    },
  );

  await withEnv(
    {
      THRYVEXA_VAULT_SECRET: "acceptance-vault-key-0123456789abcdef",
      THRYVEXA_VAULT_BACKEND: "os-keychain",
      BETTER_AUTH_SECRET: "ignored-when-vault-secret-is-set",
    },
    () => {
      assert.deepEqual(getVaultBackendInfo(), { mode: "os-keychain", algorithm: "aes-256-gcm" });

      const cipherA = encryptSecret("my-secret-token-value");
      const cipherB = encryptSecret("my-secret-token-value");
      assert.ok(cipherA.startsWith("v2:"), "Expected v2: envelope prefix");
      assert.notEqual(cipherA, cipherB, "Expected unique random IV per encryption");
      assert.equal(cipherA.slice(3).split(".").length, 3);
      assert.equal(decryptSecret(cipherA), "my-secret-token-value");
      assert.equal(decryptSecret(cipherB), "my-secret-token-value");

      // Tampering and malformed envelopes fail closed
      assert.equal(decryptSecret(null), null);
      assert.equal(decryptSecret(""), null);
      assert.equal(decryptSecret("plaintext"), null);
      assert.equal(decryptSecret("v2:bad.payload"), null);
      const tampered = `${cipherA.slice(0, -1)}${cipherA.endsWith("A") ? "B" : "A"}`;
      assert.equal(decryptSecret(tampered), null);

      // v1 JSON envelope + v2 JSON decryption compatibility
      const v1Payload = encryptVaultJson({ apiKey: "sk-test-123", headers: { "x-api": "1" } });
      assert.ok(v1Payload.startsWith("v1:"));
      assert.deepEqual(decryptVaultJson(v1Payload), {
        apiKey: "sk-test-123",
        headers: { "x-api": "1" },
      });

      const v2Json = encryptSecret(JSON.stringify({ nested: true, count: 42 }));
      assert.deepEqual(decryptVaultJson(v2Json), { nested: true, count: 42 });

      // OAuth state signing and verification
      const stateToken = signOAuthState({ userId: "usr_42", provider: "github", ts: 1700000000 });
      assert.deepEqual(verifyOAuthState(stateToken), {
        userId: "usr_42",
        provider: "github",
        ts: 1700000000,
      });
      assert.equal(verifyOAuthState(`${stateToken}tamper`), null);
      assert.equal(verifyOAuthState("no-dot-token"), null);
    },
  );
});

test("M1-03: redactSecrets, redactUnknown, and maskApiKey scrub credentials and vault envelopes", () => {
  const input = [
    "v1=v1:abcdefghijkl.mnopqrstuvwx.yz0123456789",
    "v2=v2:abcdefghijkl.mnopqrstuvwx.yz0123456789",
    "openai=sk-proj-abcdefghijklmnopqrstuvwxyz1234",
    "anthropic=sk-ant-api03-abcdefghijklmnopqrstuvwx",
    "groq=gsk_abcdefghijklmnopqrstuvwxyz1234",
    "github=ghp_abcdefghijklmnopqrstuvwxyz1234567890",
    "slack=xoxb-1111111111-2222222222-secretabcdef",
    "whatsapp=EAA1234567890abcdefghijklmnop",
    "Authorization: Bearer top_secret_bearer_token_value_99",
    "smtp=smtps://user:superSecretSmtpPass@smtp.example.com:465",
    "webhook_secret=whsec_super_secret_signing_value",
  ].join(" | ");

  const scrubbed = redactSecrets(input);
  for (const leak of [
    "yz0123456789",
    "sk-proj-abcdefghijklmnopqrstuvwxyz1234",
    "sk-ant-api03-",
    "gsk_abcdefghijklmnopqrstuvwxyz",
    "ghp_abcdefghijklmnopqrstuvwxyz",
    "xoxb-1111111111",
    "EAA1234567890",
    "top_secret_bearer_token_value_99",
    "superSecretSmtpPass",
    "whsec_super_secret_signing_value",
  ]) {
    assert.ok(!scrubbed.includes(leak), `Expected ${leak} to be redacted`);
  }

  const redactedObj = redactUnknown({
    smtpPass: "raw-password-value",
    encryptedHeaders: "v2:secret.tag.data",
    nested: { authorization: "Bearer abcdefghijklmnopqrstuvwxyz", safeLabel: "ok" },
  });
  assert.equal(redactedObj.smtpPass, "[REDACTED]");
  assert.equal(redactedObj.encryptedHeaders, "[REDACTED]");
  assert.equal(redactedObj.nested.authorization, "[REDACTED]");
  assert.equal(redactedObj.nested.safeLabel, "ok");

  assert.equal(maskApiKey("sk-or-v1-1234567890abcd"), "sk-o••••abcd");
  assert.equal(maskApiKey("short"), "••••");
});

test("M1-04: approvals.server.ts enforces create, list, decide, and fail-closed requireApprovedArtifact", async (t) => {
  const { pg, sql } = await createAcceptancePglite();
  t.after(async () => {
    await pg.close();
  });

  const payload = { target: "production", cmd: "deploy" };
  const hash = computeApprovalArtifactHash(payload);
  const hashReordered = computeApprovalArtifactHash({ cmd: "deploy", target: "production" });
  assert.equal(hash, hashReordered, "Artifact hash must normalize object key ordering");

  const req1 = await createApprovalRequest(
    {
      userId: "user_a",
      projectId: "proj_1",
      source: "deploy",
      runId: "run_1",
      actionType: "production_deploy",
      authorityLevel: 5,
      target: "vercel:production",
      payloadPreview: "deploying with token=ghp_abcdefghijklmnopqrstuvwxyz1234567890",
      artifactHash: hash,
    },
    sql,
  );
  assert.equal(req1.status, "pending");
  assert.ok(!req1.payloadPreview.includes("ghp_"), "payloadPreview must redact secrets on creation");

  const req2 = await createApprovalRequest(
    {
      userId: "user_a",
      projectId: "proj_1",
      source: "plugin",
      actionType: "whatsapp.send_message",
      authorityLevel: 3,
      target: "+15551234567",
      payloadPreview: "Outbound WhatsApp message",
      artifactHash: computeApprovalArtifactHash({ to: "+15551234567", body: "hi" }),
    },
    sql,
  );

  // List filters
  const pendingDeploy = await listApprovalRequests("user_a", { status: "pending", source: "deploy" }, sql);
  assert.equal(pendingDeploy.length, 1);
  assert.equal(pendingDeploy[0].id, req1.id);

  // Reject missing ID or empty hash
  await assert.rejects(
    () => requireApprovedArtifact({ id: "", userId: "user_a", artifactHash: hash }, sql),
    ApprovalDeniedError,
  );
  await assert.rejects(
    () => requireApprovedArtifact({ id: req1.id, userId: "user_a", artifactHash: "" }, sql),
    ApprovalDeniedError,
  );

  // Reject pending status
  await assert.rejects(
    () => requireApprovedArtifact({ id: req1.id, userId: "user_a", artifactHash: hash, source: "deploy" }, sql),
    ApprovalDeniedError,
  );

  // Reject wrong user
  assert.equal(await getApprovalRequest(req1.id, "user_b", sql), null);
  await assert.rejects(
    () => requireApprovedArtifact({ id: req1.id, userId: "user_b", artifactHash: hash, source: "deploy" }, sql),
    ApprovalNotFoundError,
  );

  // Deny req2 and confirm fail-closed
  const denied = await decideApprovalRequest(
    { id: req2.id, userId: "user_a", decision: "denied", note: "Not now" },
    sql,
  );
  assert.equal(denied.status, "denied");
  assert.equal(denied.decisionNote, "Not now");
  await assert.rejects(
    () =>
      requireApprovedArtifact(
        { id: req2.id, userId: "user_a", artifactHash: req2.artifactHash, source: "plugin" },
        sql,
      ),
    ApprovalDeniedError,
  );

  // Approve req1
  const approved = await decideApprovalRequest(
    { id: req1.id, userId: "user_a", decision: "approved", note: "Verified" },
    sql,
  );
  assert.equal(approved.status, "approved");
  assert.ok(approved.decidedAt);

  // Double-decision fails with ApprovalConflictError
  await assert.rejects(
    () => decideApprovalRequest({ id: req1.id, userId: "user_a", decision: "denied" }, sql),
    ApprovalConflictError,
  );

  // Mismatched hash fails closed
  await assert.rejects(
    () =>
      requireApprovedArtifact(
        { id: req1.id, userId: "user_a", artifactHash: "tampered_hash", source: "deploy" },
        sql,
      ),
    ApprovalDeniedError,
  );

  // Mismatched source fails closed
  await assert.rejects(
    () => requireApprovedArtifact({ id: req1.id, userId: "user_a", artifactHash: hash, source: "mcp" }, sql),
    ApprovalDeniedError,
  );

  // Validation error on invalid input
  await assert.rejects(
    () =>
      createApprovalRequest(
        {
          userId: "",
          source: "deploy",
          actionType: "x",
          authorityLevel: 5,
          target: "t",
          payloadPreview: "",
          artifactHash: "h",
        },
        sql,
      ),
    ApprovalValidationError,
  );

  // Valid approved artifact passes
  const verified = await requireApprovedArtifact(
    { id: req1.id, userId: "user_a", artifactHash: hash, source: "deploy" },
    sql,
  );
  assert.equal(verified.id, req1.id);
  assert.equal(verified.status, "approved");
});

test("M1-05: Direct Google & GitHub OAuth provider metadata and system status flags align with env", async (t) => {
  const { pg, sql } = await createAcceptancePglite();
  t.after(async () => {
    await pg.close();
  });

  const providerIds = DIRECT_OAUTH_PROVIDERS.map((p) => p.provider);
  assert.deepEqual(providerIds, ["google", "github"]);
  assert.ok(GROK_PROVIDERS.length >= 1);

  await withEnv(
    {
      GOOGLE_CLIENT_ID: "google-id-test",
      GOOGLE_CLIENT_SECRET: "google-secret-test",
      GITHUB_CLIENT_ID: "github-id-test",
      GITHUB_CLIENT_SECRET: "github-secret-test",
    },
    async () => {
      assert.deepEqual(getConfiguredAuthProviders(), { google: true, github: true });
      const status = await getSystemInfrastructureStatus({ workspaceRoot: process.cwd(), sqlOverride: sql });
      assert.deepEqual(status.authProviders, { google: true, github: true });
      assert.deepEqual(status.environmentSummary.authProviders, { google: true, github: true });
    },
  );

  await withEnv(
    {
      GOOGLE_CLIENT_ID: "partial-only-no-secret",
      GOOGLE_CLIENT_SECRET: undefined,
      GITHUB_CLIENT_ID: undefined,
      GITHUB_CLIENT_SECRET: undefined,
    },
    () => {
      assert.deepEqual(getConfiguredAuthProviders(), { google: false, github: false });
    },
  );
});
