import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { decideApprovalRequest } from "../../modules/security/approvals.server.ts";
import {
  cleanupTempWorkspace,
  createAcceptancePglite,
  createTempWorkspace,
  loadRepoModule,
  loadSrcModule,
  withEnv,
} from "./helpers/pglite-harness.ts";
import { startDeployMockServer } from "./helpers/protocol-servers.ts";

test("M6-01: command-policy classifies read, build/test, Level>=3 approval, and blocked commands", async () => {
  const policyMod = await loadSrcModule<Record<string, any>>("modules/security/command-policy.ts");
  assert.equal(typeof policyMod.classifyCommand, "function");

  const safe = policyMod.classifyCommand("git status");
  assert.equal(safe.tier, "safe_read");

  const buildTest = policyMod.classifyCommand("npm test");
  assert.equal(buildTest.tier, "workspace_build_test");

  const approval = policyMod.classifyCommand("git push origin main");
  assert.equal(approval.tier, "approval_required");

  const blocked = policyMod.classifyCommand("sudo rm -rf /");
  assert.equal(blocked.tier, "blocked");
});

test("M6-02: Multi-tab pure-Node terminal isolates tabs, runs commands, gates Level>=3 stdin behind HITL, and closes cleanly", async (t) => {
  const { pg, sql } = await createAcceptancePglite();
  const ws = createTempWorkspace("thryvexa-term-");
  t.after(async () => {
    await pg.close();
    cleanupTempWorkspace(ws);
  });

  const termMod = await loadSrcModule<Record<string, any>>(
    "modules/terminal/session-manager.server.ts",
  );

  const createTabFn = termMod.createTerminalTab ?? termMod.createTab;
  const execTabFn = termMod.executeTabCommand ?? termMod.runTabCommand ?? termMod.writeTabInput;
  const getTabFn = termMod.getTerminalTab ?? termMod.getTab;
  const closeTabFn = termMod.closeTerminalTab ?? termMod.closeTab;

  assert.equal(typeof createTabFn, "function", "Expected createTab/createTerminalTab export");
  assert.equal(typeof execTabFn, "function", "Expected executeTabCommand/writeTabInput export");
  assert.equal(typeof closeTabFn, "function", "Expected closeTab/closeTerminalTab export");

  const userId = "user_term_1";
  const tab1 = await createTabFn({ userId, projectId: "proj_t", cwd: ws, title: "Tab 1" });
  const tab2 = await createTabFn({ userId, projectId: "proj_t", cwd: ws, title: "Tab 2" });
  assert.ok(tab1.tabId && tab2.tabId);
  assert.notEqual(tab1.tabId, tab2.tabId);

  try {
    // Safe command in Tab 1 does not leak into Tab 2
    const cmdRes = await execTabFn({
      userId,
      tabId: tab1.tabId,
      command: "echo terminal-tab-1-ok",
      sql,
    });
    assert.ok(cmdRes);

    // Wait briefly for buffered stdout if streaming asynchronously
    await new Promise((r) => setTimeout(r, 400));
    if (typeof getTabFn === "function") {
      const snap1 = await getTabFn(userId, tab1.tabId);
      const snap2 = await getTabFn(userId, tab2.tabId);
      const out1 = JSON.stringify(snap1);
      const out2 = JSON.stringify(snap2);
      assert.ok(out1.includes("terminal-tab-1-ok") || JSON.stringify(cmdRes).includes("terminal-tab-1-ok"));
      assert.ok(!out2.includes("terminal-tab-1-ok"), "Tab 1 output must not leak into Tab 2");
    }

    // Level >= 3 command pauses behind HITL approval and is withheld until approved
    const gated = await execTabFn({
      userId,
      tabId: tab1.tabId,
      command: "git push origin main",
      sql,
    });
    assert.ok(
      gated?.requiresApproval === true || gated?.status === "pending_approval",
      "Expected Level>=3 terminal command to pause behind HITL approval",
    );
    assert.ok(gated?.approvalId, "Expected approvalId for gated terminal command");

    // Verify approval record exists in DB with source = 'terminal'
    const aprRows = await sql.query<{ source: string; status: string }>(
      `select source, status from ide_approval_requests where id = $1`,
      [gated.approvalId],
    );
    assert.equal(aprRows[0]?.source, "terminal");
    assert.equal(aprRows[0]?.status, "pending");
  } finally {
    await closeTabFn(userId, tab1.tabId);
    await closeTabFn(userId, tab2.tabId);
    if (typeof termMod.shutdownAllTerminalTabs === "function") {
      await termMod.shutdownAllTerminalTabs();
    }
  }
});

test("M6-03: Deployment Engine executes Vercel, Netlify, Cloudflare, GitHub, hardened Docker, encrypted env vars, and HITL production gating", async (t) => {
  const { pg, sql } = await createAcceptancePglite();
  const deployMock = await startDeployMockServer();
  const ws = createTempWorkspace("thryvexa-deploy-");

  t.after(async () => {
    await deployMock.close();
    await pg.close();
    cleanupTempWorkspace(ws);
  });

  writeFileSync(
    join(ws, "package.json"),
    JSON.stringify({ name: "deploy-app", version: "1.0.0", scripts: { build: "echo built" } }, null, 2),
    "utf8",
  );
  writeFileSync(join(ws, "index.html"), "<h1>THRYVEXA Deploy Test</h1>", "utf8");

  const user = { id: "user_deploy_1", email: "deploy@thryvexa.test", name: "Deploy User" };
  await sql.query(`insert into ide_user_profiles (id, email, display_name) values ($1, $2, $3)`, [
    user.id,
    user.email,
    user.name,
  ]);
  await sql.query(
    `insert into ide_projects (id, owner_id, name, workspace_path) values ($1, $2, $3, $4)`,
    ["proj_dpl", user.id, "Deploy App", ws],
  );

  const deployEngineMod = await loadSrcModule<Record<string, any>>("modules/deploy/engine.server.ts");
  const setEnvFn =
    deployEngineMod.upsertProjectEnvVar ?? deployEngineMod.setProjectEnvVar ?? deployEngineMod.saveProjectEnvVar;
  const listEnvFn = deployEngineMod.listProjectEnvVars;
  const executeDeployFn = deployEngineMod.executeDeployment ?? deployEngineMod.triggerDeployment;

  assert.equal(typeof executeDeployFn, "function", "Expected executeDeployment export");

  await withEnv({ THRYVEXA_VAULT_SECRET: "deploy-vault-secret-0123456789abcdef" }, async () => {
    // 1. Encrypted ide_project_env_vars storage & masked reads
    if (typeof setEnvFn === "function" && typeof listEnvFn === "function") {
      await setEnvFn(
        {
          userId: user.id,
          projectId: "proj_dpl",
          target: "vercel",
          environment: "production",
          envKey: "STRIPE_SECRET_KEY",
          value: "sk_live_super_secret_deploy_value_999",
        },
        sql,
      );

      const rawDbEnv = await sql.query<{ encrypted_value: string }>(
        `select encrypted_value from ide_project_env_vars where project_id = 'proj_dpl'`,
      );
      assert.ok(rawDbEnv[0]?.encrypted_value.startsWith("v2:") || rawDbEnv[0]?.encrypted_value.startsWith("v1:"));
      assert.ok(!rawDbEnv[0]?.encrypted_value.includes("sk_live_super_secret_deploy_value_999"));

      const summaries = await listEnvFn(
        { userId: user.id, projectId: "proj_dpl", target: "vercel", environment: "production" },
        sql,
      );
      assert.equal(summaries.length, 1);
      assert.ok(!JSON.stringify(summaries).includes("sk_live_super_secret_deploy_value_999"));
    }

    // 2. Preview deployments hit local HTTP mock servers directly for vercel, netlify, cloudflare, github
    for (const target of ["vercel", "netlify", "cloudflare", "github"] as const) {
      const reqCountBefore = deployMock.requests.length;
      const res = await executeDeployFn(
        {
          userId: user.id,
          projectId: "proj_dpl",
          workspaceRoot: ws,
          target,
          environment: "preview",
          apiBaseUrl: deployMock.url,
          allowLocalhost: true,
          token: `tok_${target}_test_123456`,
          accountId: "acc_123",
          siteId: "site_123",
          projectName: "deploy-app",
          owner: "acme",
          repo: "deploy-app",
          workflowId: "deploy.yml",
        },
        sql,
      );
      assert.equal(res.status, "succeeded", `Expected preview deploy for ${target} to succeed: ${String(res.error)}`);
      assert.ok(deployMock.requests.length > reqCountBefore, `Expected HTTP call to mock server for ${target}`);
    }

    // 3. Docker provider generates hardened multi-stage non-root Dockerfile
    const dockerRes = await executeDeployFn(
      {
        userId: user.id,
        projectId: "proj_dpl",
        workspaceRoot: ws,
        target: "docker",
        environment: "preview",
        dryRun: true,
      },
      sql,
    );
    const dockerfilePath = join(ws, "Dockerfile");
    const dockerfileContent = existsSync(dockerfilePath)
      ? readFileSync(dockerfilePath, "utf8")
      : JSON.stringify(dockerRes);
    assert.ok(/FROM\s+/i.test(dockerfileContent), "Expected Dockerfile FROM stage");
    assert.ok(/USER\s+/i.test(dockerfileContent) || /nonroot|node/i.test(dockerfileContent), "Expected non-root user in Dockerfile");

    // 4. Production deployment MUST pause behind HITL approval before calling provider API
    const reqsBeforeProd = deployMock.requests.length;
    let prodBlocked: any = null;
    try {
      prodBlocked = await executeDeployFn(
        {
          userId: user.id,
          projectId: "proj_dpl",
          workspaceRoot: ws,
          target: "vercel",
          environment: "production",
          apiBaseUrl: deployMock.url,
          allowLocalhost: true,
          token: "tok_vercel_prod_123456",
        },
        sql,
      );
    } catch (err: any) {
      if (err?.name === "DeployApprovalRequiredError" && err?.deployment) {
        prodBlocked = err.deployment;
      } else {
        throw err;
      }
    }
    assert.equal(prodBlocked.status, "pending_approval");
    assert.equal(deployMock.requests.length, reqsBeforeProd, "Unapproved production deploy must NOT call provider API");

    const deployApprovals = await sql.query<{ id: string }>(
      `select id from ide_approval_requests where user_id = $1 and source = 'deploy' and status = 'pending'`,
      [user.id],
    );
    assert.ok(deployApprovals.length >= 1, "Expected pending deploy approval record");
    const approvalId = deployApprovals[0].id;
    await decideApprovalRequest({ id: approvalId, userId: user.id, decision: "approved" }, sql);

    const prodApproved = await executeDeployFn(
      {
        userId: user.id,
        projectId: "proj_dpl",
        workspaceRoot: ws,
        target: "vercel",
        environment: "production",
        apiBaseUrl: deployMock.url,
        allowLocalhost: true,
        token: "tok_vercel_prod_123456",
        approvalId,
      },
      sql,
    );
    assert.equal(prodApproved.status, "succeeded");
    assert.ok(deployMock.requests.length > reqsBeforeProd);
  });
});

test("M6-04: electron/vault.ts safeStorage fallback and electron/preview.ts partition & visibility contracts", async (t) => {
  const userDataDir = createTempWorkspace("thryvexa-evault-");
  t.after(() => cleanupTempWorkspace(userDataDir));

  const evaultMod = await loadRepoModule<Record<string, any>>("electron/vault.ts");
  const initElectronVaultFn =
    evaultMod.initializeElectronVault ?? evaultMod.initElectronVault ?? evaultMod.loadOrCreateElectronVaultSecret;

  assert.equal(typeof initElectronVaultFn, "function", "Expected Electron vault initializer export");

  // 1. Headless fallback when safeStorage is unavailable
  const fallbackResult = await initElectronVaultFn({
    userDataDir,
    safeStorage: { isEncryptionAvailable: () => false },
  });
  assert.equal(fallbackResult.mode ?? fallbackResult.backend, "local-keyfile");
  assert.ok(String(fallbackResult.secret ?? "").length >= 32);

  // 2. OS keychain path when safeStorage is available
  const osKeychainDir = createTempWorkspace("thryvexa-evault-os-");
  t.after(() => cleanupTempWorkspace(osKeychainDir));
  const osResult = await initElectronVaultFn({
    userDataDir: osKeychainDir,
    safeStorage: {
      isEncryptionAvailable: () => true,
      encryptString: (s: string) => Buffer.from(`sealed:${s}`, "utf8"),
      decryptString: (b: Buffer) => b.toString("utf8").replace(/^sealed:/, ""),
    },
  });
  assert.equal(osResult.mode ?? osResult.backend, "os-keychain");
  assert.ok(String(osResult.secret ?? "").length >= 32);

  // 3. Static contract check on electron/preview.ts (partition + z-order IPC)
  const previewPath = join(process.cwd(), "electron", "preview.ts");
  assert.ok(existsSync(previewPath), "Expected electron/preview.ts");
  const previewSrc = readFileSync(previewPath, "utf8");
  assert.ok(previewSrc.includes("persist:thryvexa-preview"), "Expected isolated preview partition");
  assert.ok(previewSrc.includes("thryvexa:preview-set-visible"), "Expected z-order visibility IPC");
});
