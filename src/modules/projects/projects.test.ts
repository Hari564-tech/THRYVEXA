import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import {
  ProjectForbiddenError,
  ProjectNotFoundError,
  createProjectForUser,
  deleteProjectForUser,
  getProjectForUser,
  listProjectsForUser,
  updateProjectForUser,
} from "./projects.server.ts";

test("projects CRUD enforces strict per-user ownership and rejects cross-user access (TEST 19)", async () => {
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

  const alice = { id: "user_alice", email: "alice@example.com", name: "Alice" };
  const bob = { id: "user_bob", email: "bob@example.com", name: "Bob" };

  const created = await createProjectForUser(
    alice,
    {
      name: "Alice Confidential Repo",
      description: "Isolated workspace owned by Alice",
      techStack: ["typescript", "react"],
    },
    sql,
  );
  assert.ok(created.id.startsWith("proj_"));
  assert.equal(created.ownerId, alice.id);
  assert.equal(created.role, "owner");

  // Alice sees her project; Bob sees empty list
  const aliceProjects = await listProjectsForUser(alice.id, sql);
  const bobProjects = await listProjectsForUser(bob.id, sql);
  assert.equal(aliceProjects.length, 1);
  assert.equal(bobProjects.length, 0);

  // Cross-user read/update/delete by Bob MUST reject with ProjectForbiddenError (403)
  await assert.rejects(() => getProjectForUser(bob.id, created.id, sql), ProjectForbiddenError);
  await assert.rejects(
    () => updateProjectForUser(bob.id, created.id, { name: "Hijacked" }, sql),
    ProjectForbiddenError,
  );
  await assert.rejects(() => deleteProjectForUser(bob.id, created.id, sql), ProjectForbiddenError);

  // Alice can read, update, and delete her own project
  const updated = await updateProjectForUser(alice.id, created.id, { name: "Alice Renamed" }, sql);
  assert.equal(updated.name, "Alice Renamed");

  const deleted = await deleteProjectForUser(alice.id, created.id, sql);
  assert.equal(deleted.deleted, true);

  await assert.rejects(() => getProjectForUser(alice.id, created.id, sql), ProjectNotFoundError);

  await pg.close();
});
