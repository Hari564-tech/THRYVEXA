import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { ProjectForbiddenError, createProjectForUser } from "../projects/projects.server.ts";
import {
  extractSymbolsFromContent,
  indexWorkspaceProject,
  listIndexedFiles,
  listProjectMemory,
  retrieveScopedContext,
  saveProjectMemory,
} from "./context.server.ts";

test("project-context extracts symbols, indexes files, redacts memory secrets, and enforces ownership", async () => {
  const tsSyms = extractSymbolsFromContent(
    "typescript",
    "export interface AlphaConfig {}\nexport async function buildWidget() {}\nexport class Engine {}",
  );
  assert.deepEqual(tsSyms, ["AlphaConfig", "buildWidget", "Engine"]);

  const sqlSyms = extractSymbolsFromContent("sql", "create table if not exists ide_projects (id text);");
  assert.deepEqual(sqlSyms, ["ide_projects"]);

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

  const alice = { id: "user_ctx_alice", email: "alice@ctx.local", name: "Alice" };
  const bob = { id: "user_ctx_bob", email: "bob@ctx.local", name: "Bob" };

  const project = await createProjectForUser(alice, { name: "Context Repo" }, sql);
  const idx = await indexWorkspaceProject(alice.id, project.id, root, sql);
  assert.ok(idx.indexedCount >= 5);
  assert.ok(idx.totalSymbols >= 5);

  const files = await listIndexedFiles(alice.id, project.id, sql);
  assert.ok(files.some((f) => f.relativePath.endsWith("package.json") || f.relativePath.includes("src/")));

  // Secret leakage inside user memory note MUST be scrubbed cleanly
  const saved = await saveProjectMemory(
    alice.id,
    project.id,
    {
      scope: "architecture",
      title: "Model gateway keys & routing",
      content: "Use OpenRouter BYOK; never store sk-or-v1-leakedsecret1234567890 in DB.",
    },
    sql,
  );
  assert.ok(!saved.content.includes("leakedsecret1234567890"));
  assert.ok(saved.content.includes("[REDACTED"));

  const retrieved = await retrieveScopedContext({
    userId: alice.id,
    projectId: project.id,
    query: "Model gateway routing",
    agentScopes: ["architecture_decisions", "files_and_symbols"],
    sqlOverride: sql,
  });
  assert.equal(retrieved.memoryCount, 1);
  assert.ok(retrieved.contextBlock.includes("Model gateway keys"));

  // Cross-user isolation check
  await assert.rejects(() => listProjectMemory(bob.id, project.id, sql), ProjectForbiddenError);

  await pg.close();
});
