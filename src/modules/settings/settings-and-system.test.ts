import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { createWorkspaceDirectoryMutation } from "../file-system/workspace-writer.server.ts";
import { createProjectForUser } from "../projects/projects.server.ts";
import { checkDistributedRateLimit, checkRateLimit, rateLimitResponse, resetRateLimitBuckets } from "../security/rate-limit.server.ts";
import { ProtectedPathError } from "../file-system/workspace-writer.server.ts";
import { getSystemInfrastructureStatus } from "../system/status.server.ts";
import { getUserSettings, updateUserSettings } from "./user-settings.server.ts";

test("rate limiter enforces sliding window caps and returns 429 Retry-After", () => {
  resetRateLimitBuckets();
  const policy = { keyPrefix: "test_chat", limit: 2, windowMs: 10_000 };
  const d1 = checkRateLimit("user:alice", policy, 1000);
  const d2 = checkRateLimit("user:alice", policy, 2000);
  const d3 = checkRateLimit("user:alice", policy, 3000);

  assert.equal(d1.allowed, true);
  assert.equal(d2.allowed, true);
  assert.equal(d3.allowed, false);
  assert.ok(d3.retryAfterSeconds >= 1);

  const res = rateLimitResponse(d3);
  assert.equal(res.status, 429);
  assert.ok(Number(res.headers.get("Retry-After")) >= 1);
});

test("user settings persist non-sensitive preferences in PGLite and system status probes real DB/workspace", async (t) => {
  const pg = new PGlite();
  await pg.waitReady;
  const tempRoot = mkdtempSync(join(tmpdir(), "nexus-settings-"));
  t.after(async () => {
    await pg.close();
    rmSync(tempRoot, { recursive: true, force: true });
  });

  const repoRoot = process.cwd();
  await pg.exec(readFileSync(join(repoRoot, "migrations", "0001_auth.sql"), "utf8"));
  await pg.exec(readFileSync(join(repoRoot, "migrations", "0002_workspace.sql"), "utf8"));
  await pg.exec(readFileSync(join(repoRoot, "migrations", "0003_nexus_ide.sql"), "utf8"));
  await pg.exec(readFileSync(join(repoRoot, "migrations", "0004_rate_limits.sql"), "utf8"));

  const sql = {
    query: async <T = Record<string, unknown>>(text: string, params?: unknown[]) => {
      const res = await pg.query<T>(text, params);
      return res.rows;
    },
  };

  const user = { id: "user_pref_1", email: "pref@nexus.local", name: "Pref User" };
  const defaults = await getUserSettings(user, sql);
  assert.equal(defaults.preferences.theme, "dark");
  assert.equal(defaults.preferences.editorFontSize, 13);

  const updated = await updateUserSettings(
    user,
    {
      defaultRoutingMode: "quality",
      defaultModelId: "gemini-flash",
      preferences: {
        theme: "light",
        accent: "violet",
        editorFontSize: 15,
        reducedMotion: true,
        chatDefaultMode: "plan",
        roleModels: { supervisor: "groq-gpt-120b", debugger: "gemini-flash" },
      },
    },
    sql,
  );
  assert.equal(updated.defaultRoutingMode, "quality");
  assert.equal(updated.preferences.theme, "light");
  assert.equal(updated.preferences.accent, "violet");
  assert.equal(updated.preferences.editorFontSize, 15);
  assert.equal(updated.preferences.reducedMotion, true);
  assert.equal(updated.preferences.roleModels.debugger, "gemini-flash");

  // Verify createWorkspaceDirectoryMutation blocks protected paths and creates safe nested folders
  const proj = await createProjectForUser(user, { name: "Settings Dir Test" }, sql);
  const createdDir = await createWorkspaceDirectoryMutation({
    userId: user.id,
    projectId: proj.id,
    workspaceRoot: tempRoot,
    path: "src/components/new-dir",
    sqlOverride: sql,
  });
  assert.equal(createdDir.created, true);

  await assert.rejects(
    () =>
      createWorkspaceDirectoryMutation({
        userId: user.id,
        projectId: proj.id,
        workspaceRoot: tempRoot,
        path: ".git/hooks",
        sqlOverride: sql,
      }),
    ProtectedPathError,
  );

  // System status accurately reflects live workspace + database ping
  const status = await getSystemInfrastructureStatus({
    workspaceRoot: repoRoot,
    hasSessionByok: false,
    sqlOverride: sql,
  });
  assert.equal(status.ok, true);
  assert.ok(status.services.some((s) => s.id === "database" && s.state === "running"));
  assert.ok(status.services.some((s) => s.id === "orchestrator-sse"));

  // Distributed DB-backed rate limiter shares limits cleanly across independent restarts/buckets
  resetRateLimitBuckets();
  const distPolicy = { keyPrefix: "dist_test", limit: 2, windowMs: 30_000 };
  const r1 = await checkDistributedRateLimit("user:shared_tenant", distPolicy, sql);
  const r2 = await checkDistributedRateLimit("user:shared_tenant", distPolicy, sql);
  const r3 = await checkDistributedRateLimit("user:shared_tenant", distPolicy, sql);
  assert.equal(r1.source, "database");
  assert.equal(r1.allowed, true);
  assert.equal(r2.allowed, true);
  assert.equal(r3.allowed, false);
  assert.equal(r3.source, "database");
  assert.ok(r3.retryAfterSeconds >= 1);
});
