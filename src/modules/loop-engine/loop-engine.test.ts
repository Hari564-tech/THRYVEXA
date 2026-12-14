import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { ensureOrchestrationProject } from "../orchestrator/runs.server.ts";
import { classifyLoopType, getLoopContract, LOOP_CONTRACTS } from "./contracts.ts";
import { buildAndPersistLoopContext, detectContextDrift } from "./context-engine.server.ts";
import {
  assertTransitionPhase,
  canTransitionPhase,
  evaluateStopConditions,
  InvalidLoopTransitionError,
} from "./state-machine.ts";
import { AciApprovalRequiredError, AciPermissionError, executeAciTool } from "./tool-gateway.server.ts";
import { LOOP_TYPES } from "./types.ts";

async function setupLoopDb() {
  const pg = new PGlite();
  await pg.waitReady;
  const root = process.cwd();
  for (const m of [
    "0001_auth.sql",
    "0002_workspace.sql",
    "0003_nexus_ide.sql",
    "0004_rate_limits.sql",
    "0005_connectors_and_providers.sql",
    "0006_loop_engine.sql",
  ]) {
    await pg.exec(readFileSync(join(root, "migrations", m), "utf8"));
  }
  const sql = {
    query: async <T = Record<string, unknown>>(text: string, params?: unknown[]) => {
      const res = await pg.query<T>(text, params);
      return res.rows;
    },
  };
  return { pg, sql };
}

test("Loop Engine state machine enforces legal transitions and rejects illegal ones", () => {
  assert.equal(canTransitionPhase("CREATED", "CONTEXT_BUILDING"), true);
  assert.equal(canTransitionPhase("VERIFYING", "DIAGNOSING"), true);
  assert.equal(canTransitionPhase("DIAGNOSING", "REPAIRING"), true);
  assert.equal(canTransitionPhase("REPAIRING", "VERIFYING"), true);
  assert.equal(canTransitionPhase("REVIEWING", "COMPLETED"), true);

  assert.equal(canTransitionPhase("CREATED", "COMPLETED"), false);
  assert.equal(canTransitionPhase("COMPLETED", "EXECUTING"), false);
  assert.throws(() => assertTransitionPhase("COMPLETED", "REPAIRING"), InvalidLoopTransitionError);
  assert.throws(() => assertTransitionPhase("CREATED", "DELIVER" as never), InvalidLoopTransitionError);
});

test("All 11 specialized loop contracts define formal boundaries and classifier routes accurately", () => {
  assert.equal(Object.keys(LOOP_CONTRACTS).length, LOOP_TYPES.length);
  for (const t of LOOP_TYPES) {
    const c = getLoopContract(t);
    assert.ok(c.allowedTriggers.length >= 1);
    assert.ok(c.stopConditionSummary.length > 5);
    assert.ok(c.defaultBudgets.maxIterations > 0);
  }
  assert.equal(classifyLoopType("Understand repository structure and map modules"), "project_understanding");
  assert.equal(classifyLoopType("Fix failing unit test in auth suite"), "test_repair");
  assert.equal(classifyLoopType("Fix TypeScript compiler error on build"), "build_repair");
  assert.equal(classifyLoopType("Build responsive React dashboard"), "ui_engineering");
  assert.equal(classifyLoopType("Audit XSS vulnerability in routes"), "security_remediation");
  assert.equal(classifyLoopType("Add multi-tenant invoice billing backend"), "feature_development");
});

test("Stop conditions halt runaway retries, zero-diff stalls, and exhausted budgets", () => {
  const baseBudget = getLoopContract("feature_development").defaultBudgets;
  const ok = evaluateStopConditions(baseBudget, {
    usedIterations: 1,
    usedTokens: 1000,
    usedToolCalls: 2,
    repairAttempts: 0,
    repeatedIdenticalFailures: 0,
    lastFailureFingerprint: null,
    zeroDiffTurns: 0,
    startedAtMs: Date.now(),
  });
  assert.equal(ok.stop, false);

  const repeated = evaluateStopConditions(baseBudget, {
    usedIterations: 4,
    usedTokens: 5000,
    usedToolCalls: 8,
    repairAttempts: 2,
    repeatedIdenticalFailures: 3,
    lastFailureFingerprint: "err",
    zeroDiffTurns: 0,
    startedAtMs: Date.now(),
  });
  assert.equal(repeated.stop, true);
  assert.equal(repeated.targetPhase, "FAILED");

  const zeroDiff = evaluateStopConditions(baseBudget, {
    usedIterations: 3,
    usedTokens: 4000,
    usedToolCalls: 6,
    repairAttempts: 0,
    repeatedIdenticalFailures: 0,
    lastFailureFingerprint: null,
    zeroDiffTurns: 3,
    startedAtMs: Date.now(),
  });
  assert.equal(zeroDiff.stop, true);
  assert.equal(zeroDiff.targetPhase, "BLOCKED");
});

test("Context Engine detects drift and ACI Tool Gateway enforces authority + stale invalidation", async () => {
  const { pg, sql } = await setupLoopDb();
  const ws = mkdtempSync(join(tmpdir(), "tvx-loop-unit-"));
  mkdirSync(join(ws, "src"), { recursive: true });
  writeFileSync(join(ws, "package.json"), JSON.stringify({ name: "sample", scripts: { test: "node -v" } }), "utf8");
  writeFileSync(join(ws, "src", "index.ts"), "export const v = 1;\n", "utf8");

  const user = { id: "usr_loop_1", email: "loop@local", name: "Loop Dev" };
  const proj = await ensureOrchestrationProject(user, undefined, sql);
  await sql.query(
    `insert into ide_agent_runs (id, project_id, owner_id, user_instruction, status, loop_phase)
     values ('run_unit_1', $1, $2, 'Test ACI', 'running', 'CONTEXT_BUILDING')`,
    [proj.id, user.id],
  );

  const ctx = await buildAndPersistLoopContext({
    runId: "run_unit_1",
    projectId: proj.id,
    ownerId: user.id,
    workspaceRoot: ws,
    objective: "Inspect index.ts",
    sqlOverride: sql,
  });
  assert.ok(ctx.fileHashes["src/index.ts"]);
  assert.equal(detectContextDrift(ctx, ws).drifted, false);

  // Permission enforcement: architect lacks `workspace_write`? Let's test `planner` writing file!
  await assert.rejects(
    () =>
      executeAciTool({
        runId: "run_unit_1",
        projectId: proj.id,
        userId: user.id,
        agentId: "planner",
        workspaceRoot: ws,
        toolName: "create_file",
        args: { path: "src/new.ts", content: "export const x = 2;\n" },
        sqlOverride: sql,
      }),
    AciPermissionError,
  );

  // Level 5 delete requires approval when maxAuthorityLevel = 3
  await assert.rejects(
    () =>
      executeAciTool({
        runId: "run_unit_1",
        projectId: proj.id,
        userId: user.id,
        agentId: "backend",
        workspaceRoot: ws,
        toolName: "delete_file",
        args: { path: "src/index.ts" },
        maxAuthorityLevel: 3,
        sqlOverride: sql,
      }),
    AciApprovalRequiredError,
  );

  // Valid Level 2 write via backend triggers drift detection & records observation
  const writeRes = await executeAciTool({
    runId: "run_unit_1",
    projectId: proj.id,
    userId: user.id,
    agentId: "backend",
    workspaceRoot: ws,
    toolName: "apply_patch",
    args: { path: "src/index.ts", search: "v = 1", replace: "v = 2" },
    maxAuthorityLevel: 3,
    sqlOverride: sql,
  });
  assert.equal(writeRes.ok, true);
  assert.equal(writeRes.changedPath, "src/index.ts");
  assert.equal(detectContextDrift(ctx, ws).drifted, true);

  rmSync(ws, { recursive: true, force: true });
  await pg.close();
});
