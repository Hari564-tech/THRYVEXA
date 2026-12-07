#!/usr/bin/env node
/**
 * Runs electron-builder with TEMP/TMP pointed to workspace drive (avoiding tight
 * system-drive temp quotas on multi-drive Windows machines), then cleans temp dir.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(process.cwd());
const TEMP_DIR = join(ROOT, ".tmp-builder");
mkdirSync(TEMP_DIR, { recursive: true });

try {
  const ebCli = join(ROOT, "node_modules", "electron-builder", "cli.js");
  const extraArgs = process.argv.slice(2);
  const res = spawnSync(process.execPath, [ebCli, ...extraArgs], {
    cwd: ROOT,
    env: {
      ...process.env,
      TEMP: TEMP_DIR,
      TMP: TEMP_DIR,
      TMPDIR: TEMP_DIR,
    },
    stdio: "inherit",
  });
  process.exitCode = res.status ?? 1;
} finally {
  rmSync(TEMP_DIR, { recursive: true, force: true });
}
