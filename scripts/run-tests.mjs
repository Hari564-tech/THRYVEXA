#!/usr/bin/env node
/**
 * Runs every unit/integration test file sequentially in its own clean Node process
 * with `--test-isolation=none`, preventing Node 23/24 parent test-runner IPC pipe
 * deadlocks with PGLite WASM workers while reporting every failure cleanly.
 */
import { spawnSync } from "node:child_process";

const TEST_FILES = [
  "src/lib/app-data/app-data.test.ts",
  "src/lib/app-data/readiness-schedule.test.ts",
  "src/lib/auth/gate-identity.test.ts",
  "src/lib/auth/sign-in-gate.test.ts",
  "src/lib/preview-path-prefix.test.ts",
  "src/lib/cortex.test.ts",
  "src/lib/workspace-schema.test.ts",
  "src/lib/ide-store.test.ts",
  "src/modules/security/security.test.ts",
  "src/modules/orchestrator/architecture.test.ts",
  "src/modules/orchestrator/orchestrator-runtime.test.ts",
  "src/modules/db/migration.test.ts",
  "src/modules/file-system/workspace-reader.test.ts",
  "src/modules/file-system/workspace-writer.test.ts",
  "src/modules/projects/projects.test.ts",
  "src/modules/model-gateway/gateway.test.ts",
  "src/modules/model-gateway/ollama.test.ts",
  "src/modules/project-context/context.test.ts",
  "src/modules/terminal/runner.test.ts",
  "src/modules/browser-tools/qa.test.ts",
  "src/modules/orchestrator/repair-loop.test.ts",
  "src/modules/loop-engine/loop-engine.test.ts",
  "src/modules/loop-engine/loop-benchmarks.test.ts",
  "src/modules/agent-runtime/workspace-agent.test.ts",
  "src/modules/agents/custom-agents.test.ts",
  "src/modules/deploy/readiness.test.ts",
  "src/modules/settings/settings-and-system.test.ts",
  "src/modules/workspace/desktop.test.ts",
];

let passedFiles = 0;
const failedFiles = [];

for (const file of TEST_FILES) {
  console.log(`\n▶ [test] ${file}`);
  const res = spawnSync(
    process.execPath,
    ["--experimental-strip-types", "--test", "--test-isolation=none", file],
    { stdio: "inherit", cwd: process.cwd() },
  );
  if (res.status !== 0) {
    console.error(`✖ [test] Failed in ${file} (exit ${String(res.status)})`);
    failedFiles.push(file);
  } else {
    passedFiles += 1;
  }
}

if (failedFiles.length > 0) {
  console.error(`\n✖ [test] ${failedFiles.length} test file(s) failed: ${failedFiles.join(", ")}`);
  process.exit(1);
}

console.log(`\n✔ [test] All ${passedFiles}/${TEST_FILES.length} test files passed cleanly.`);
