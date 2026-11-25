import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { createProjectForUser } from "../projects/projects.server.ts";
import { PathSecurityError } from "../security/path-guard.ts";
import {
  FileConflictError,
  ProtectedPathError,
  deleteWorkspaceFileMutation,
  listChangeSets,
  patchWorkspaceFileMutation,
  rollbackChangeSet,
  writeWorkspaceFileMutation,
} from "./workspace-writer.server.ts";

test("workspace-writer supports atomic create, conflict guard, patch, delete, rollback, and path protection", async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), "nexus-writer-"));
  const pg = new PGlite();
  await pg.waitReady;

  const repoRoot = process.cwd();
  await pg.exec(readFileSync(join(repoRoot, "migrations", "0001_auth.sql"), "utf8"));
  await pg.exec(readFileSync(join(repoRoot, "migrations", "0002_workspace.sql"), "utf8"));
  await pg.exec(readFileSync(join(repoRoot, "migrations", "0003_nexus_ide.sql"), "utf8"));

  const sql = {
    query: async <T = Record<string, unknown>>(text: string, params?: unknown[]) => {
      const res = await pg.query<T>(text, params);
      return res.rows;
    },
  };

  try {
    const user = { id: "user_writer_1", email: "writer@nexus.local", name: "Writer" };
    const project = await createProjectForUser(user, { name: "Writer Test" }, sql);

    // Block traversal & protected files
    await assert.rejects(
      () =>
        writeWorkspaceFileMutation({
          userId: user.id,
          projectId: project.id,
          workspaceRoot: tempRoot,
          path: "../escape.txt",
          content: "bad",
          sqlOverride: sql,
        }),
      PathSecurityError,
    );
    await assert.rejects(
      () =>
        writeWorkspaceFileMutation({
          userId: user.id,
          projectId: project.id,
          workspaceRoot: tempRoot,
          path: ".env.production",
          content: "SECRET=1",
          sqlOverride: sql,
        }),
      ProtectedPathError,
    );

    // Create new file atomically
    const created = await writeWorkspaceFileMutation({
      userId: user.id,
      projectId: project.id,
      workspaceRoot: tempRoot,
      path: "src/hello.ts",
      content: "export const greeting = 'v1';\n",
      mode: "create",
      sqlOverride: sql,
    });
    assert.equal(created.file.path, "src/hello.ts");
    assert.ok(existsSync(join(tempRoot, "src/hello.ts")));

    // Optimistic sha256 mismatch rejects cleanly
    await assert.rejects(
      () =>
        writeWorkspaceFileMutation({
          userId: user.id,
          projectId: project.id,
          workspaceRoot: tempRoot,
          path: "src/hello.ts",
          content: "stale overwrite",
          expectedSha256: "deadbeef",
          sqlOverride: sql,
        }),
      FileConflictError,
    );

    // Surgical patch
    const patched = await patchWorkspaceFileMutation({
      userId: user.id,
      projectId: project.id,
      workspaceRoot: tempRoot,
      path: "src/hello.ts",
      search: "'v1'",
      replace: "'v2'",
      sqlOverride: sql,
    });
    assert.equal(readFileSync(join(tempRoot, "src/hello.ts"), "utf8"), "export const greeting = 'v2';\n");
    assert.ok(patched.changeSet.diffs[0].unifiedDiff.includes("+'v2'") || patched.changeSet.diffs[0].unifiedDiff.includes("+export const greeting = 'v2';"));

    // Delete + Rollback restores deleted file byte-for-byte
    const deleted = await deleteWorkspaceFileMutation({
      userId: user.id,
      projectId: project.id,
      workspaceRoot: tempRoot,
      path: "src/hello.ts",
      sqlOverride: sql,
    });
    assert.equal(existsSync(join(tempRoot, "src/hello.ts")), false);

    const restored = await rollbackChangeSet(user.id, project.id, deleted.changeSet.id, tempRoot, sql);
    assert.equal(restored.rolledBack, true);
    assert.equal(readFileSync(join(tempRoot, "src/hello.ts"), "utf8"), "export const greeting = 'v2';\n");

    const sets = await listChangeSets(user.id, project.id, sql);
    assert.equal(sets.length, 3);
    assert.equal(sets[0].status, "rolled_back");
  } finally {
    await pg.close();
    rmSync(tempRoot, { recursive: true, force: true });
  }
});
