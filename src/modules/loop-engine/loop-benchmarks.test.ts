import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { ensureOrchestrationProject } from "../orchestrator/runs.server.ts";
import {
  computeLoopQualityMetrics,
  controlLoopRun,
  decideLoopApproval,
  getLoopRunDetail,
  recoverInterruptedRuns,
  startLoopRun,
} from "./controller.server.ts";

async function setupBenchmarkDb() {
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
    "0007_thryvexa_v2.sql",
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

test("Benchmark 8: No model configured stops honestly at BLOCKED with zero fake output", async () => {
  const { pg, sql } = await setupBenchmarkDb();
  const ws = mkdtempSync(join(tmpdir(), "tvx-bench8-"));
  const user = { id: "usr_bench8", email: "b8@local", name: "Bench8" };
  const detail = await startLoopRun({
    user,
    objective: "Build a todo web app",
    keys: {},
    workspaceRoot: ws,
    sqlOverride: sql,
  });

  assert.equal(detail.run.loopPhase, "BLOCKED");
  assert.equal(detail.run.stopReason, "AI_NOT_CONFIGURED");
  assert.equal(detail.delivery?.deliveryState, "blocked");
  assert.equal(detail.run.usedTokens, 0);
  assert.equal(detail.observations.length, 0);

  rmSync(ws, { recursive: true, force: true });
  await pg.close();
});

test("Benchmark 1 & 5: New UI Project + Playwright verification delivers COMPLETED_VERIFIED", async () => {
  const { pg, sql } = await setupBenchmarkDb();
  const ws = mkdtempSync(join(tmpdir(), "tvx-bench1-"));
  const user = { id: "usr_bench1", email: "b1@local", name: "Bench1" };

  const mockFetch = (async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body || "{}"));
    const sys = String(body?.messages?.[0]?.content || "");
    const usr = String(body?.messages?.[1]?.content || "");
    if (sys.includes("Supervisor Agent")) {
      return Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({
                planSummary: "Build standalone Todo UI HTML page cleanly",
                tasks: [
                  {
                    id: "t1",
                    title: "Create Todo web app HTML",
                    description: "Create responsive index.html with add/edit/delete todo DOM controls",
                    assignedAgent: "frontend",
                    dependsOn: [],
                    writePaths: ["index.html"],
                  },
                ],
              }),
            },
          },
        ],
        usage: { prompt_tokens: 90, completion_tokens: 60 },
      });
    }
    if (usr.includes("Fresh Verifications")) {
      return Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({
                verdict: "approved",
                findings: [],
                summary: "HTML structure, disk write, and Playwright browser check approved.",
              }),
            },
          },
        ],
        usage: { prompt_tokens: 50, completion_tokens: 30 },
      });
    }
    return Response.json({
      choices: [
        {
          message: {
            content: JSON.stringify({
              summary: "Created responsive index.html Todo app.",
              files: [
                {
                  path: "index.html",
                  content:
                    '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Todo Loop</title></head><body><main><h1>Todo List</h1><button id="add">Add Task</button></main></body></html>',
                },
              ],
            }),
          },
        },
      ],
      usage: { prompt_tokens: 70, completion_tokens: 80 },
    });
  }) as typeof fetch;

  const detail = await startLoopRun({
    user,
    objective: "Build a responsive todo web app interface",
    loopType: "ui_engineering",
    keys: { groqKey: "gsk_test_1234567890" },
    workspaceRoot: ws,
    sqlOverride: sql,
    fetchImpl: mockFetch,
  });

  assert.equal(existsSync(join(ws, "index.html")), true);
  assert.equal(detail.run.loopPhase, "COMPLETED");
  assert.equal(detail.delivery?.deliveryState, "completed_verified");
  assert.ok(detail.verifications.some((v) => v.verifierTool === "filesystem_verifier" && v.passed));
  assert.ok(detail.verifications.some((v) => v.verifierTool === "security_scanner" && v.passed));
  assert.ok(detail.verifications.some((v) => v.verifierTool === "playwright_qa" && v.passed));
  assert.equal(detail.review?.verdict, "approved");

  rmSync(ws, { recursive: true, force: true });
  await pg.close();
});

test("Benchmark 2, 3 & 4: Existing Project Modification, Failing Test Diagnosis & Automated Repair Loop", async () => {
  const { pg, sql } = await setupBenchmarkDb();
  const ws = mkdtempSync(join(tmpdir(), "tvx-bench3-"));
  mkdirSync(join(ws, "src"), { recursive: true });
  writeFileSync(
    join(ws, "package.json"),
    JSON.stringify({ name: "buggy-calc", scripts: { test: "node --test math.test.mjs" } }),
    "utf8",
  );
  writeFileSync(
    join(ws, "math.mjs"),
    "export function add(a, b) { return a + b; }\n",
    "utf8",
  );
  writeFileSync(
    join(ws, "math.test.mjs"),
    'import test from "node:test"; import assert from "node:assert/strict"; import { multiply } from "./math.mjs"; test("multiply works", () => { assert.equal(multiply(3, 4), 12); });\n',
    "utf8",
  );

  const user = { id: "usr_bench3", email: "b3@local", name: "Bench3" };
  let turn = 0;

  const mockFetch = (async (_url: string, init?: RequestInit) => {
    turn += 1;
    const body = JSON.parse(String(init?.body || "{}"));
    const sys = String(body?.messages?.[0]?.content || "");
    if (sys.includes("Supervisor Agent")) {
      return Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({
                planSummary: "Add multiply export to existing math.mjs",
                tasks: [
                  {
                    id: "t1",
                    title: "Implement buggy multiply first",
                    description: "Update math.mjs keeping existing add helper",
                    assignedAgent: "backend",
                    dependsOn: [],
                    writePaths: ["math.mjs"],
                  },
                ],
              }),
            },
          },
        ],
        usage: { prompt_tokens: 60, completion_tokens: 50 },
      });
    }
    if (sys.includes("Repair Controller")) {
      return Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({
                diagnosis: "multiply returned addition instead of product",
                patches: [
                  {
                    path: "math.mjs",
                    action: "patch",
                    search: "return a + b * 0",
                    replace: "return a * b",
                  },
                ],
              }),
            },
          },
        ],
        usage: { prompt_tokens: 80, completion_tokens: 55 },
      });
    }
    if (sys.includes("code-review") || String(body?.messages?.[1]?.content || "").includes("Fresh Verifications")) {
      return Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({
                verdict: "approved",
                findings: [],
                summary: "Repair fixed multiply without touching unrelated add helper.",
              }),
            },
          },
        ],
        usage: { prompt_tokens: 40, completion_tokens: 25 },
      });
    }
    // Initial implementation intentionally introduces bug so Repair Controller must diagnose & fix!
    return Response.json({
      choices: [
        {
          message: {
            content: JSON.stringify({
              summary: `Turn ${turn}: added multiply`,
              files: [
                {
                  path: "math.mjs",
                  content: "export function add(a, b) { return a + b; }\nexport function multiply(a, b) { return a + b * 0; }\n",
                },
              ],
            }),
          },
        },
      ],
      usage: { prompt_tokens: 60, completion_tokens: 50 },
    });
  }) as typeof fetch;

  const detail = await startLoopRun({
    user,
    objective: "Fix multiply bug in math.mjs so unit tests pass without breaking add",
    loopType: "bug_fix",
    explicitTestCommand: "npm test",
    keys: { groqKey: "gsk_test_1234567890" },
    workspaceRoot: ws,
    sqlOverride: sql,
    fetchImpl: mockFetch,
  });

  const finalMath = readFileSync(join(ws, "math.mjs"), "utf8");
  assert.ok(finalMath.includes("export function add(a, b)"));
  assert.ok(finalMath.includes("return a * b"));
  assert.equal(detail.run.loopPhase, "COMPLETED");
  // Older verification failed and was invalidated (stale=true) once Repair modified math.mjs!
  assert.ok(detail.verifications.some((v) => !v.passed && v.stale));
  assert.ok(detail.verifications.some((v) => v.verifierTool === "command_test" && v.passed && !v.stale));

  const metrics = await computeLoopQualityMetrics(user.id, detail.run.projectId, sql);
  assert.equal(metrics.completedVerifiedRuns, 1);
  assert.ok(metrics.repairSuccessRate > 0);

  rmSync(ws, { recursive: true, force: true });
  await pg.close();
});

test("Benchmark 6: Security boundary gates Level 5 delete_file with SHA-256 hash check", async () => {
  const { pg, sql } = await setupBenchmarkDb();
  const ws = mkdtempSync(join(tmpdir(), "tvx-bench6-"));
  writeFileSync(join(ws, "temp.txt"), "initial-data\n", "utf8");
  const user = { id: "usr_bench6", email: "b6@local", name: "Bench6" };

  const mockFetch = (async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body || "{}"));
    const sys = String(body?.messages?.[0]?.content || "");
    if (sys.includes("Supervisor Agent")) {
      return Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({
                planSummary: "Delete obsolete temp.txt after approval",
                tasks: [
                  {
                    id: "t1",
                    title: "Delete temp.txt",
                    description: "Remove obsolete temp.txt",
                    assignedAgent: "backend",
                    dependsOn: [],
                    writePaths: ["temp.txt"],
                  },
                ],
              }),
            },
          },
        ],
        usage: { prompt_tokens: 40, completion_tokens: 30 },
      });
    }
    if (String(body?.messages?.[1]?.content || "").includes("Fresh Verifications")) {
      return Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({ verdict: "approved", findings: [], summary: "Deletion verified cleanly." }),
            },
          },
        ],
        usage: { prompt_tokens: 20, completion_tokens: 15 },
      });
    }
    return Response.json({
      choices: [
        {
          message: {
            content: '<tool_call>{"name":"delete_file","args":{"path":"temp.txt"}}</tool_call>',
          },
        },
      ],
      usage: { prompt_tokens: 30, completion_tokens: 20 },
    });
  }) as typeof fetch;

  const paused = await startLoopRun({
    user,
    objective: "Delete temp.txt",
    loopType: "feature_development",
    maxAuthorityLevel: 3,
    keys: { groqKey: "gsk_test_1234567890" },
    workspaceRoot: ws,
    sqlOverride: sql,
    fetchImpl: mockFetch,
  });

  assert.equal(paused.run.loopPhase, "WAITING_FOR_APPROVAL");
  assert.equal(existsSync(join(ws, "temp.txt")), true);
  assert.equal(paused.approvals.length, 1);
  const apr = paused.approvals[0];
  const expectedHash = createHash("sha256").update(readFileSync(join(ws, "temp.txt"))).digest("hex");
  assert.equal(apr.artifactHash, expectedHash);

  // Grant approval with matching file hash -> file gets deleted cleanly & run completes
  const resumed = await decideLoopApproval({
    userId: user.id,
    runId: paused.run.id,
    approvalId: apr.id,
    approve: true,
    workspaceRoot: ws,
    keys: { groqKey: "gsk_test_1234567890" },
    sqlOverride: sql,
    fetchImpl: mockFetch,
  });
  assert.equal(existsSync(join(ws, "temp.txt")), false);
  assert.equal(resumed.run.loopPhase, "COMPLETED");

  rmSync(ws, { recursive: true, force: true });
  await pg.close();
});

test("Benchmark 7: Interruption recovery pauses mid-flight run without duplicating finished tasks", async () => {
  const { pg, sql } = await setupBenchmarkDb();
  const user = { id: "usr_bench7", email: "b7@local", name: "Bench7" };
  const proj = await ensureOrchestrationProject(user, undefined, sql);

  await sql.query(
    `insert into ide_agent_runs (id, project_id, owner_id, user_instruction, status, loop_phase)
     values ('run_int_1', $1, $2, 'Interrupted build', 'running', 'EXECUTING')`,
    [proj.id, user.id],
  );
  await sql.query(
    `insert into ide_tasks (id, run_id, project_id, title, assigned_agent, status, verification_stage)
     values ('t_done', 'run_int_1', $1, 'Step 1', 'architect', 'completed', 'executed'),
            ('t_inflight', 'run_int_1', $1, 'Step 2', 'backend', 'running', 'planned')`,
    [proj.id],
  );

  const recovery = await recoverInterruptedRuns({ userId: user.id, sqlOverride: sql });
  assert.deepEqual(recovery.recoveredRunIds, ["run_int_1"]);

  const after = await getLoopRunDetail(user.id, "run_int_1", sql);
  assert.equal(after.run.loopPhase, "PAUSED");
  assert.equal(after.tasks.find((t) => t.id === "t_done")?.status, "completed");
  assert.equal(after.tasks.find((t) => t.id === "t_inflight")?.status, "ready");
  assert.ok(after.events.some((e) => e.eventType === "loop.recovered"));

  // Operator pause/cancel verification on non-terminal state
  const cancelled = await controlLoopRun({
    userId: user.id,
    runId: "run_int_1",
    action: "cancel",
    workspaceRoot: process.cwd(),
    keys: {},
    sqlOverride: sql,
  });
  assert.equal(cancelled.run.loopPhase, "CANCELLED");

  await pg.close();
});
