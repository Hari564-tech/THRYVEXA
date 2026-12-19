import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { listChangeSets } from "../file-system/workspace-writer.server.ts";
import { ProjectForbiddenError } from "../projects/projects.server.ts";
import { continueAutonomousExecution, startAutonomousOrchestration } from "./engine.server.ts";
import { ensureOrchestrationProject, getRunSnapshotForUser, updateTaskState } from "./runs.server.ts";

test("orchestrator decomposes goal, enforces approval gate, resumes on approval, and isolates per-user runs", async () => {
  const pg = new PGlite();
  await pg.waitReady;

  const root = process.cwd();
  await pg.exec(readFileSync(join(root, "migrations", "0001_auth.sql"), "utf8"));
  await pg.exec(readFileSync(join(root, "migrations", "0002_workspace.sql"), "utf8"));
  await pg.exec(readFileSync(join(root, "migrations", "0003_nexus_ide.sql"), "utf8"));
  await pg.exec(readFileSync(join(root, "migrations", "0004_rate_limits.sql"), "utf8"));
  await pg.exec(readFileSync(join(root, "migrations", "0005_connectors_and_providers.sql"), "utf8"));
  await pg.exec(readFileSync(join(root, "migrations", "0006_loop_engine.sql"), "utf8"));
  await pg.exec(readFileSync(join(root, "migrations", "0007_thryvexa_v2.sql"), "utf8"));

  const sql = {
    query: async <T = Record<string, unknown>>(text: string, params?: unknown[]) => {
      const res = await pg.query<T>(text, params);
      return res.rows;
    },
  };

  const alice = { id: "user_orch_alice", email: "alice@orch.local", name: "Alice" };
  const bob = { id: "user_orch_bob", email: "bob@orch.local", name: "Bob" };

  const project = await ensureOrchestrationProject(alice, null, sql);

  let stepCalls = 0;
  const mockFetch = (async (_url: string, init?: RequestInit) => {
    stepCalls += 1;
    const body = JSON.parse(String(init?.body || "{}"));
    const sys = String(body?.messages?.[0]?.content || "");
    if (sys.includes("Supervisor Agent of NEXUS IDE")) {
      return Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({
                complexity: "medium",
                planSummary: "Plan API schema then request deployment readiness check",
                tasks: [
                  {
                    id: "t1",
                    title: "Design service contract",
                    description: "Specify endpoint DTOs",
                    assignedAgent: "architect",
                    dependsOn: [],
                    writePaths: ["src/modules/shared/contracts.ts"],
                  },
                  {
                    id: "t2",
                    title: "Prepare production deploy checklist",
                    description: "Validate deploy settings",
                    assignedAgent: "devops",
                    dependsOn: ["t1"],
                    writePaths: ["vercel.json"],
                  },
                ],
              }),
            },
          },
        ],
        usage: { prompt_tokens: 120, completion_tokens: 90 },
      });
    }

    return Response.json({
      choices: [{ message: { content: `Completed step (${stepCalls}) cleanly.` } }],
      usage: { prompt_tokens: 80, completion_tokens: 50 },
    });
  }) as typeof fetch;

  const events: string[] = [];
  const snapshot1 = await startAutonomousOrchestration({
    user: alice,
    projectId: project.id,
    instruction: "Design contract and deploy",
    routingMode: "smart",
    keys: { groqKey: "gsk_test1234567890" },
    workspaceRoot: root,
    sqlOverride: sql,
    fetchImpl: mockFetch,
    onEvent: (ev) => events.push(ev.type),
  });

  // t1 completed immediately; t2 (`devops` + `vercel.json`) MUST pause at `awaiting_approval`
  assert.equal(snapshot1.run.status, "awaiting_approval");
  assert.equal(snapshot1.tasks.length, 2);
  assert.equal(snapshot1.tasks[0].status, "completed");
  assert.equal(snapshot1.tasks[1].status, "awaiting_approval");
  assert.ok(events.includes("run.planned"));
  assert.ok(events.includes("task.completed"));
  assert.ok(events.includes("task.approval_required"));

  // Cross-user read MUST reject with 403 ProjectForbiddenError
  await assert.rejects(() => getRunSnapshotForUser(bob.id, snapshot1.run.id, sql), ProjectForbiddenError);

  // Explicitly approve task 2 and resume execution
  await updateTaskState(snapshot1.tasks[1].id, { status: "ready" }, sql);
  const snapshot2 = await continueAutonomousExecution({
    runId: snapshot1.run.id,
    userId: alice.id,
    keys: { groqKey: "gsk_test1234567890" },
    workspaceRoot: root,
    sqlOverride: sql,
    fetchImpl: mockFetch,
    approvedTaskIds: new Set([snapshot1.tasks[1].id]),
  });

  assert.equal(snapshot2.run.status, "completed");
  assert.equal(snapshot2.tasks[1].status, "completed");
  assert.ok(snapshot2.run.usedTokens > 0);
  assert.ok(snapshot2.events.length >= 5);

  await pg.close();
});

test("orchestrator executes real workspace file writes with ide_change_sets rollback and real testing verification", async (t) => {
  const pg = new PGlite();
  await pg.waitReady;
  const tempRoot = mkdtempSync(join(tmpdir(), "nexus-orch-exec-"));
  t.after(async () => {
    await pg.close();
    rmSync(tempRoot, { recursive: true, force: true });
  });

  const repoRoot = process.cwd();
  await pg.exec(readFileSync(join(repoRoot, "migrations", "0001_auth.sql"), "utf8"));
  await pg.exec(readFileSync(join(repoRoot, "migrations", "0002_workspace.sql"), "utf8"));
  await pg.exec(readFileSync(join(repoRoot, "migrations", "0003_nexus_ide.sql"), "utf8"));
  await pg.exec(readFileSync(join(repoRoot, "migrations", "0004_rate_limits.sql"), "utf8"));
  await pg.exec(readFileSync(join(repoRoot, "migrations", "0005_connectors_and_providers.sql"), "utf8"));
  await pg.exec(readFileSync(join(repoRoot, "migrations", "0006_loop_engine.sql"), "utf8"));
  await pg.exec(readFileSync(join(repoRoot, "migrations", "0007_thryvexa_v2.sql"), "utf8"));

  const sql = {
    query: async <T = Record<string, unknown>>(text: string, params?: unknown[]) => {
      const res = await pg.query<T>(text, params);
      return res.rows;
    },
  };

  const user = { id: "user_exec_1", email: "exec@nexus.local", name: "Exec" };
  const project = await ensureOrchestrationProject(user, null, sql);
  writeFileSync(
    join(tempRoot, "package.json"),
    JSON.stringify({ name: "orch-exec-lab", scripts: { test: "node --check src/math.mjs" } }),
    "utf8",
  );

  const mockFetch = (async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body || "{}"));
    const sys = String(body?.messages?.[0]?.content || "");
    if (sys.includes("Supervisor Agent of NEXUS IDE")) {
      return Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({
                complexity: "low",
                planSummary: "Create helper module and verify cleanly",
                tasks: [
                  {
                    id: "t1",
                    title: "Create math helper",
                    description: "Write src/math.mjs exporting add()",
                    assignedAgent: "backend",
                    dependsOn: [],
                    writePaths: ["src/math.mjs"],
                  },
                  {
                    id: "t2",
                    title: "Syntax verify math helper",
                    description: "Verify src/math.mjs via node --check",
                    assignedAgent: "testing",
                    dependsOn: ["t1"],
                    writePaths: [],
                  },
                ],
              }),
            },
          },
        ],
        usage: { prompt_tokens: 90, completion_tokens: 60 },
      });
    }

    if (sys.includes("Backend Developer Agent")) {
      return Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({
                summary: "Implemented src/math.mjs exporting add(a, b).",
                files: [
                  {
                    path: "src/math.mjs",
                    content: "export function add(a, b) {\n  return a + b;\n}\n",
                  },
                ],
              }),
            },
          },
        ],
        usage: { prompt_tokens: 70, completion_tokens: 45 },
      });
    }

    return Response.json({
      choices: [
        {
          message: {
            content: JSON.stringify({
              summary: "Verified generated syntax using restricted npm test runner.",
              verifyCommand: "npm test",
            }),
          },
        },
      ],
      usage: { prompt_tokens: 60, completion_tokens: 30 },
    });
  }) as typeof fetch;

  const snap = await startAutonomousOrchestration({
    user,
    projectId: project.id,
    instruction: "Create and verify math module",
    routingMode: "smart",
    keys: { groqKey: "gsk_test1234567890" },
    workspaceRoot: tempRoot,
    sqlOverride: sql,
    fetchImpl: mockFetch,
  });

  assert.equal(snap.run.status, "completed", JSON.stringify(snap.tasks.map((t) => ({ a: t.assignedAgent, s: t.status, st: t.verificationStage, e: t.error, r: t.resultSummary }))));
  assert.equal(snap.tasks[0]?.verificationStage, "executed");
  assert.equal(snap.tasks[1]?.verificationStage, "verified");
  assert.ok(readFileSync(join(tempRoot, "src", "math.mjs"), "utf8").includes("return a + b;"));

  const cs = await listChangeSets(user.id, project.id, sql);
  assert.equal(cs.length, 1);
  assert.equal(cs[0]?.agentId, "backend");
});

test("orchestrator fails cleanly when no AI provider is configured (never creates fake DAG)", async (t) => {
  const pg = new PGlite();
  await pg.waitReady;
  t.after(async () => {
    await pg.close();
  });

  const repoRoot = process.cwd();
  await pg.exec(readFileSync(join(repoRoot, "migrations", "0001_auth.sql"), "utf8"));
  await pg.exec(readFileSync(join(repoRoot, "migrations", "0002_workspace.sql"), "utf8"));
  await pg.exec(readFileSync(join(repoRoot, "migrations", "0003_nexus_ide.sql"), "utf8"));
  await pg.exec(readFileSync(join(repoRoot, "migrations", "0004_rate_limits.sql"), "utf8"));
  await pg.exec(readFileSync(join(repoRoot, "migrations", "0005_connectors_and_providers.sql"), "utf8"));
  await pg.exec(readFileSync(join(repoRoot, "migrations", "0006_loop_engine.sql"), "utf8"));
  await pg.exec(readFileSync(join(repoRoot, "migrations", "0007_thryvexa_v2.sql"), "utf8"));

  const sql = {
    query: async <T = Record<string, unknown>>(text: string, params?: unknown[]) => {
      const res = await pg.query<T>(text, params);
      return res.rows;
    },
  };

  const user = { id: "user_no_ai", email: "noai@orch.local", name: "NoAI" };
  const project = await ensureOrchestrationProject(user, null, sql);

  const snap = await startAutonomousOrchestration({
    user,
    projectId: project.id,
    instruction: "Build a todo app",
    routingMode: "smart",
    keys: {},
    workspaceRoot: repoRoot,
    sqlOverride: sql,
  });

  assert.equal(snap.run.status, "failed");
  assert.equal(snap.tasks.length, 0);
  assert.ok(snap.events.some((e) => e.eventType === "run.failed"));
});
