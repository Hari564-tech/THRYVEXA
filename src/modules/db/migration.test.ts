import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

test("migrations 0001_auth, 0002, and 0003 apply cleanly on PGLite and enforce constraints", async () => {
  const pg = new PGlite();
  await pg.waitReady;

  const root = process.cwd();
  const m0001 = readFileSync(join(root, "migrations", "0001_auth.sql"), "utf8");
  const m0002 = readFileSync(join(root, "migrations", "0002_workspace.sql"), "utf8");
  const m0003 = readFileSync(join(root, "migrations", "0003_nexus_ide.sql"), "utf8");
  const m0004 = readFileSync(join(root, "migrations", "0004_rate_limits.sql"), "utf8");
  const m0005 = readFileSync(join(root, "migrations", "0005_connectors_and_providers.sql"), "utf8");
  const m0006 = readFileSync(join(root, "migrations", "0006_loop_engine.sql"), "utf8");

  await pg.exec(m0001);
  await pg.exec(m0002);
  await pg.exec(m0003);
  await pg.exec(m0004);
  await pg.exec(m0005);
  await pg.exec(m0006);

  await pg.query(
    "insert into ide_user_profiles (id, email, display_name) values ($1, $2, $3)",
    ["usr_1", "dev@example.com", "Dev User"],
  );
  await pg.query(
    "insert into ide_projects (id, owner_id, name, description) values ($1, $2, $3, $4)",
    ["proj_1", "usr_1", "Nexus Beta", "Multi-agent workspace"],
  );
  await pg.query(
    "insert into ide_agent_runs (id, project_id, owner_id, user_instruction, status) values ($1, $2, $3, $4, $5)",
    ["run_1", "proj_1", "usr_1", "Build auth module", "planning"],
  );
  await pg.query(
    "insert into ide_tasks (id, run_id, project_id, title, assigned_agent) values ($1, $2, $3, $4, $5)",
    ["task_1", "run_1", "proj_1", "Design schema", "database"],
  );
  await pg.query(
    "insert into ide_tasks (id, run_id, project_id, title, assigned_agent) values ($1, $2, $3, $4, $5)",
    ["task_2", "run_1", "proj_1", "Implement API", "backend"],
  );
  await pg.query(
    "insert into ide_task_dependencies (task_id, depends_on_task_id) values ($1, $2)",
    ["task_2", "task_1"],
  );

  // Reject self dependency check constraint
  await assert.rejects(async () => {
    await pg.query(
      "insert into ide_task_dependencies (task_id, depends_on_task_id) values ($1, $2)",
      ["task_1", "task_1"],
    );
  });

  // Reject invalid routing mode
  await assert.rejects(async () => {
    await pg.query(
      "insert into ide_user_settings (user_id, default_routing_mode) values ($1, $2)",
      ["usr_1", "invalid-mode"],
    );
  });

  await pg.close();
});
