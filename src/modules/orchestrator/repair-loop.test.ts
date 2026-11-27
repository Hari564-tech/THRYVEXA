import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { listChangeSets } from "../file-system/workspace-writer.server.ts";
import { listProjectMemory } from "../project-context/context.server.ts";
import { createProjectForUser, ensureProjectUserProfile } from "../projects/projects.server.ts";
import { runSelfCorrectionRepairLoop } from "./repair-loop.server.ts";

async function setupPglite() {
  const db = new PGlite();
  await db.waitReady;
  const repoRoot = process.cwd();
  await db.exec(readFileSync(join(repoRoot, "migrations", "0001_auth.sql"), "utf8"));
  await db.exec(readFileSync(join(repoRoot, "migrations", "0002_workspace.sql"), "utf8"));
  await db.exec(readFileSync(join(repoRoot, "migrations", "0003_nexus_ide.sql"), "utf8"));
  return {
    db,
    sql: {
      query: async <T = Record<string, unknown>>(text: string, params?: unknown[]) => {
        const res = await db.query<T>(text, params);
        return res.rows;
      },
    },
  };
}

test("self-correction repair loop diagnoses real syntax/runtime failure, applies atomic patch, re-verifies, and passes independent review", async (t) => {
  const { db, sql } = await setupPglite();
  const root = mkdtempSync(join(tmpdir(), "nexus-repair-ok-"));
  t.after(async () => {
    await db.close();
    rmSync(root, { recursive: true, force: true });
  });

  const user = { id: "user_repair_1", email: "dev@nexus.local", name: "Dev" };
  await ensureProjectUserProfile(sql, user);
  const project = await createProjectForUser(user, { name: "Repair Lab" }, sql);

  const filePath = join(root, "calc.mjs");
  writeFileSync(filePath, "export function sum(a, b) {\n  return a + ;\n}\n", "utf8");

  let llmCall = 0;
  const fakeFetch: typeof fetch = async () => {
    llmCall += 1;
    const payload =
      llmCall === 1
        ? {
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    diagnosis: "Complete missing right-hand operand `b` in sum().",
                    path: "calc.mjs",
                    search: "return a + ;",
                    replace: "return a + b;",
                  }),
                },
              },
            ],
            usage: { prompt_tokens: 180, completion_tokens: 60 },
          }
        : {
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    approved: true,
                    criticalIssues: [],
                    summary: "Patch cleanly resolves syntax error with zero security findings.",
                  }),
                },
              },
            ],
            usage: { prompt_tokens: 140, completion_tokens: 45 },
          };
    return new Response(JSON.stringify(payload), { status: 200 });
  };

  const report = await runSelfCorrectionRepairLoop({
    userId: user.id,
    projectId: project.id,
    workspaceRoot: root,
    command: "node --check calc.mjs",
    targetFile: "calc.mjs",
    keys: { groqKey: "gsk_test1234567890abcdefghij" },
    sqlOverride: sql,
    fetchImpl: fakeFetch,
    verifyFn: async () => {
      const check = spawnSync(process.execPath, ["--check", filePath], { encoding: "utf8" });
      return {
        ok: check.status === 0,
        exitCode: check.status,
        timedOut: false,
        durationMs: 12,
        tier: "read",
        stdout: check.stdout ?? "",
        stderr: check.stderr ?? "",
        diagnostics:
          check.status === 0
            ? []
            : [{ severity: "error", file: "calc.mjs", line: 2, column: 12, message: check.stderr || "SyntaxError", source: "node" }],
      };
    },
  });

  assert.equal(report.ok, true);
  assert.equal(report.repaired, true);
  assert.equal(report.blockedByReview, false);
  assert.equal(report.iterations.length, 1);
  assert.equal(report.iterations[0]?.verifyOk, true);
  assert.equal(report.reviewVerdict?.approved, true);
  assert.ok(readFileSync(filePath, "utf8").includes("return a + b;"));

  const changeSets = await listChangeSets(user.id, project.id, sql);
  assert.equal(changeSets.length, 1);
  assert.equal(changeSets[0]?.status, "applied");

  const memories = await listProjectMemory(user.id, project.id, sql);
  assert.ok(memories.some((m) => m.scope === "defect"));
});

test("self-correction blocks and automatically rolls back patches flagged with critical security findings", async (t) => {
  const { db, sql } = await setupPglite();
  const root = mkdtempSync(join(tmpdir(), "nexus-repair-block-"));
  t.after(async () => {
    await db.close();
    rmSync(root, { recursive: true, force: true });
  });

  const user = { id: "user_repair_2", email: "sec@nexus.local", name: "Sec" };
  await ensureProjectUserProfile(sql, user);
  const project = await createProjectForUser(user, { name: "Sec Gate Lab" }, sql);

  const filePath = join(root, "expr.mjs");
  const buggyOriginal = "export function runExpr(x) {\n  return x + ;\n}\n";
  writeFileSync(filePath, buggyOriginal, "utf8");

  let llmCall = 0;
  const fakeFetch: typeof fetch = async () => {
    llmCall += 1;
    const payload =
      llmCall === 1
        ? {
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    diagnosis: "Replace expression with dynamic eval",
                    path: "expr.mjs",
                    search: "return x + ;",
                    replace: "return eval(x);",
                  }),
                },
              },
            ],
            usage: { prompt_tokens: 100, completion_tokens: 40 },
          }
        : {
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    approved: false,
                    criticalIssues: ["Critical: arbitrary code execution via eval(x) detected."],
                    summary: "Rejected patch introducing RCE sink.",
                  }),
                },
              },
            ],
            usage: { prompt_tokens: 120, completion_tokens: 50 },
          };
    return new Response(JSON.stringify(payload), { status: 200 });
  };

  const report = await runSelfCorrectionRepairLoop({
    userId: user.id,
    projectId: project.id,
    workspaceRoot: root,
    command: "node --check expr.mjs",
    targetFile: "expr.mjs",
    keys: { groqKey: "gsk_test1234567890abcdefghij" },
    sqlOverride: sql,
    fetchImpl: fakeFetch,
    verifyFn: async () => {
      const check = spawnSync(process.execPath, ["--check", filePath], { encoding: "utf8" });
      return {
        ok: check.status === 0,
        exitCode: check.status,
        timedOut: false,
        durationMs: 10,
        tier: "read",
        stdout: "",
        stderr: check.stderr ?? "",
        diagnostics:
          check.status === 0
            ? []
            : [{ severity: "error", file: "expr.mjs", line: 2, column: 12, message: "SyntaxError", source: "node" }],
      };
    },
  });

  assert.equal(report.repaired, false);
  assert.equal(report.blockedByReview, true);
  assert.equal(report.iterations[0]?.rolledBack, true);
  assert.equal(readFileSync(filePath, "utf8"), buggyOriginal);

  const changeSets = await listChangeSets(user.id, project.id, sql);
  assert.equal(changeSets[0]?.status, "rolled_back");
});
