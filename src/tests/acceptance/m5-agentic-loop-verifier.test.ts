import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  cleanupTempWorkspace,
  createAcceptancePglite,
  createTempWorkspace,
  loadSrcModule,
} from "./helpers/pglite-harness.ts";
import { startProgrammableOpenAIServer } from "./helpers/protocol-servers.ts";

test("M5-01: scaffolder-guard provides full-stack blueprints and flags hardcoded keys, eval/exec, SQL interpolation, and missing auth/validation", async (t) => {
  const cleanRoot = createTempWorkspace("thryvexa-scaffold-clean-");
  const dirtyRoot = createTempWorkspace("thryvexa-scaffold-dirty-");
  t.after(() => {
    cleanupTempWorkspace(cleanRoot);
    cleanupTempWorkspace(dirtyRoot);
  });

  const guardMod = await loadSrcModule<Record<string, any>>(
    "modules/agent-runtime/scaffolder-guard.server.ts",
  );

  // 1. Blueprints validation
  const listBlueprintsFn =
    guardMod.listScaffoldingBlueprints ??
    guardMod.getScaffoldingBlueprints ??
    guardMod.getFullStackBlueprints;
  const blueprints =
    typeof listBlueprintsFn === "function"
      ? await listBlueprintsFn()
      : guardMod.FULLSTACK_BLUEPRINTS ?? guardMod.SCAFFOLD_BLUEPRINTS;

  assert.ok(blueprints, "Expected full-stack scaffolding blueprints export");
  const serializedBlueprints = JSON.stringify(blueprints);
  for (const bpId of ["nextjs-app", "tanstack-fullstack", "express-postgres-api", "vite-react-spa"]) {
    assert.ok(serializedBlueprints.includes(bpId), `Expected blueprint '${bpId}'`);
  }

  // 2. Clean project passes security assertions
  mkdirSync(join(cleanRoot, "src", "routes", "api"), { recursive: true });
  writeFileSync(
    join(cleanRoot, "package.json"),
    JSON.stringify({ name: "clean-app", version: "1.0.0" }, null, 2),
    "utf8",
  );
  writeFileSync(
    join(cleanRoot, ".env.example"),
    "DATABASE_URL=postgres://user:pass@localhost:5432/app\n",
    "utf8",
  );
  writeFileSync(
    join(cleanRoot, "src", "routes", "api", "items.ts"),
    [
      'import { z } from "zod";',
      "const CreateSchema = z.object({ name: z.string().min(1) });",
      "export async function POST(request: Request, user: { id: string }, sql: any) {",
      "  if (!user?.id) return Response.json({ error: 'Unauthorized' }, { status: 401 });",
      "  const parsed = CreateSchema.safeParse(await request.json());",
      "  if (!parsed.success) return Response.json({ error: 'Bad input' }, { status: 400 });",
      "  await sql.query('insert into items (user_id, name) values ($1, $2)', [user.id, parsed.data.name]);",
      "  return Response.json({ ok: true });",
      "}",
    ].join("\n"),
    "utf8",
  );

  const validateSecurityFn = guardMod.validateGeneratedProjectSecurity;
  assert.equal(typeof validateSecurityFn, "function", "Expected validateGeneratedProjectSecurity export");

  const cleanResult = await validateSecurityFn(cleanRoot);
  const cleanFindings = Array.isArray(cleanResult.findings)
    ? cleanResult.findings
    : Array.isArray(cleanResult.issues)
      ? cleanResult.issues
      : [];
  assert.equal(cleanResult.ok ?? cleanResult.passed ?? cleanFindings.length === 0, true);

  // 3. Dirty project triggers critical security findings
  mkdirSync(join(dirtyRoot, "src", "routes", "api"), { recursive: true });
  writeFileSync(
    join(dirtyRoot, "src", "secrets.ts"),
    'export const LIVE_KEY = "sk-proj-abcdefghijklmnopqrstuvwxyz123456";\n',
    "utf8",
  );
  writeFileSync(
    join(dirtyRoot, "src", "unsafe-exec.ts"),
    [
      'import { exec } from "node:child_process";',
      "export function runUserExpr(code: string, cmd: string) {",
      "  exec(cmd);",
      "  return eval(code);",
      "}",
    ].join("\n"),
    "utf8",
  );
  writeFileSync(
    join(dirtyRoot, "src", "routes", "api", "users.ts"),
    [
      "export async function POST(req: Request, db: any) {",
      "  const body = await req.json();",
      "  return db.query(`SELECT * FROM users WHERE email = '${body.email}'`);",
      "}",
    ].join("\n"),
    "utf8",
  );

  const dirtyResult = await validateSecurityFn(dirtyRoot);
  const dirtyFindings = Array.isArray(dirtyResult.findings)
    ? dirtyResult.findings
    : Array.isArray(dirtyResult.issues)
      ? dirtyResult.issues
      : [];
  assert.equal(dirtyResult.ok ?? dirtyResult.passed ?? false, false);
  assert.ok(dirtyFindings.length >= 3, `Expected >= 3 security findings, got ${dirtyFindings.length}`);
});

test("M5-02: project-verifier executes available package scripts, skips missing ones, and fails on broken scripts or security issues", async (t) => {
  const okRoot = createTempWorkspace("thryvexa-verify-ok-");
  const failRoot = createTempWorkspace("thryvexa-verify-fail-");
  t.after(() => {
    cleanupTempWorkspace(okRoot);
    cleanupTempWorkspace(failRoot);
  });

  const verifierMod = await loadSrcModule<Record<string, any>>(
    "modules/verifier/project-verifier.server.ts",
  );
  const verifyFn = verifierMod.runProjectVerification;
  assert.equal(typeof verifyFn, "function", "Expected runProjectVerification export");

  // 1. Passing workspace with `typecheck` & `test`, missing `lint` & `build`
  mkdirSync(join(okRoot, "src"), { recursive: true });
  writeFileSync(
    join(okRoot, "package.json"),
    JSON.stringify(
      {
        name: "verify-ok-app",
        version: "1.0.0",
        scripts: {
          typecheck: "node -e \"console.log('typecheck ok')\"",
          test: "node -e \"console.log('tests ok')\"",
        },
      },
      null,
      2,
    ),
    "utf8",
  );
  writeFileSync(join(okRoot, "src", "index.ts"), "export const answer = 42;\n", "utf8");

  const okReport = await verifyFn(okRoot);
  assert.equal(okReport.ok, true);
  const okChecks = Array.isArray(okReport.checks) ? okReport.checks : okReport.steps ?? [];
  assert.ok(okChecks.length >= 2);
  const skippedChecks = okChecks.filter((c: any) => c.status === "skipped");
  assert.ok(skippedChecks.length >= 1, "Expected missing lint/build scripts to be marked as 'skipped'");

  // 2. Failing workspace with failing `test` script
  mkdirSync(join(failRoot, "src"), { recursive: true });
  writeFileSync(
    join(failRoot, "package.json"),
    JSON.stringify(
      {
        name: "verify-fail-app",
        version: "1.0.0",
        scripts: {
          test: "node -e \"console.error('Assertion failed'); process.exit(1)\"",
        },
      },
      null,
      2,
    ),
    "utf8",
  );
  writeFileSync(join(failRoot, "src", "index.ts"), "export const broken = true;\n", "utf8");

  const failReport = await verifyFn(failRoot);
  assert.equal(failReport.ok, false);
  assert.ok(JSON.stringify(failReport).includes("Assertion failed") || JSON.stringify(failReport).includes("failed"));
});

test("M5-03: orchestrator engine eliminates hardcoded 3-task fallback DAG, retries planner JSON repair once, and persists per-task modelId", async (t) => {
  const { pg, sql } = await createAcceptancePglite();
  const wsFail = createTempWorkspace("thryvexa-orch-fail-");
  const wsRepair = createTempWorkspace("thryvexa-orch-repair-");

  // Server 1: returns invalid non-JSON twice (must fail explicitly, NO 3-task fallback DAG)
  const badPlannerServer = await startProgrammableOpenAIServer([
    { content: "I cannot produce JSON right now." },
    { content: "Still invalid non-json output." },
  ]);

  // Server 2: invalid JSON once -> repaired valid DAG with per-task modelId on 2nd call
  const validPlanJson = JSON.stringify({
    summary: "Create health check helper",
    tasks: [
      {
        id: "task_1",
        title: "Write health helper",
        description: "Add src/health.ts",
        assignedAgent: "backend",
        modelId: "anthropic/claude-sonnet-4",
        dependsOn: [],
        targetPaths: ["src/health.ts"],
      },
    ],
  });
  const repairPlannerServer = await startProgrammableOpenAIServer([
    { content: "NOT_VALID_JSON {" },
    { content: validPlanJson },
    { content: JSON.stringify({ ok: true, summary: "Done" }) },
  ]);

  t.after(async () => {
    await badPlannerServer.close();
    await repairPlannerServer.close();
    await pg.close();
    cleanupTempWorkspace(wsFail);
    cleanupTempWorkspace(wsRepair);
  });

  const user = { id: "user_orch_m5", email: "orch@thryvexa.test", name: "Orch User" };
  await sql.query(
    `insert into ide_user_profiles (id, email, display_name) values ($1, $2, $3)`,
    [user.id, user.email, user.name],
  );
  await sql.query(
    `insert into ide_projects (id, owner_id, name, description, workspace_path)
     values ($1, $2, $3, $4, $5)`,
    ["proj_orch_fail", user.id, "Fail Test", "No fallback DAG", wsFail],
  );
  await sql.query(
    `insert into ide_projects (id, owner_id, name, description, workspace_path)
     values ($1, $2, $3, $4, $5)`,
    ["proj_orch_repair", user.id, "Repair Test", "JSON repair", wsRepair],
  );

  const engineMod = await loadSrcModule<Record<string, any>>(
    "modules/orchestrator/engine.server.ts",
  );
  const startOrPlanFn =
    engineMod.planOrchestratorRun ??
    engineMod.runAutonomousGoal ??
    engineMod.executeOrchestratorGoal ??
    engineMod.startOrchestratorRun;

  assert.equal(typeof startOrPlanFn, "function", "Expected orchestrator engine entry function");

  // 1. Twice-invalid planner JSON MUST fail explicitly with zero fallback tasks
  let failRunResult: any = null;
  let failThrew = false;
  try {
    failRunResult = await startOrPlanFn({
      userId: user.id,
      projectId: "proj_orch_fail",
      workspaceRoot: wsFail,
      goal: "Build a billing dashboard",
      userInstruction: "Build a billing dashboard",
      keys: {
        customBaseUrl: `${badPlannerServer.url}/v1`,
        customApiKey: "test-key-123",
        customModel: "planner-mock",
      },
      preferredModelId: "custom-model",
      sqlOverride: sql,
      sql,
    });
  } catch {
    failThrew = true;
  }

  const failTasks = await sql.query<{ id: string }>(
    `select id from ide_tasks where project_id = 'proj_orch_fail'`,
  );
  assert.equal(failTasks.length, 0, "Hardcoded 3-task fallback DAG must NOT be created");
  if (!failThrew && failRunResult) {
    assert.match(String(failRunResult.run?.status ?? failRunResult.status ?? "").toUpperCase(), /FAIL/);
  }

  // 2. Single invalid planner JSON triggers repair prompt and persists task with model_id
  const repairResult = await startOrPlanFn({
    userId: user.id,
    projectId: "proj_orch_repair",
    workspaceRoot: wsRepair,
    goal: "Create a health check helper",
    userInstruction: "Create a health check helper",
    keys: {
      customBaseUrl: `${repairPlannerServer.url}/v1`,
      customApiKey: "test-key-123",
      customModel: "planner-mock",
    },
    preferredModelId: "custom-model",
    sqlOverride: sql,
    sql,
  });
  assert.ok(repairResult);
  assert.ok(
    repairPlannerServer.requests.length >= 2,
    "Expected planner JSON repair retry on 1st invalid JSON response",
  );

  const repairedTasks = await sql.query<{ id: string; model_id: string | null }>(
    `select id, model_id from ide_tasks where project_id = 'proj_orch_repair'`,
  );
  assert.equal(repairedTasks.length, 1);
  assert.equal(repairedTasks[0]?.model_id, "anthropic/claude-sonnet-4");
});
