import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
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
