#!/usr/bin/env node
/**
 * Auto-discovers and runs every unit/integration test file (`src/**\/*.test.ts`)
 * sequentially in its own clean Node process with `--test-isolation=none`,
 * preventing Node 23/24 parent test-runner IPC pipe deadlocks with PGLite WASM workers.
 */
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join, relative } from "node:path";

function discoverTestFiles(rootDir) {
  const discovered = [];
  const walk = (dir) => {
    const entries = readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile() && entry.name.endsWith(".test.ts")) {
        discovered.push(relative(process.cwd(), fullPath).replace(/\\/g, "/"));
      }
    }
  };
  walk(rootDir);
  return discovered.sort((a, b) => a.localeCompare(b));
}

const TEST_FILES = discoverTestFiles(join(process.cwd(), "src"));

if (TEST_FILES.length === 0) {
  console.error("✖ [test] No test files discovered under src/");
  process.exit(1);
}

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
