#!/usr/bin/env node
/**
 * Starts the local Vite dev server (or reuses an already-healthy http://127.0.0.1:8080)
 * and launches Electron connected to it for fast desktop iteration.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { mergeAppEnv, readAppEnv } from "./with-app-env.mjs";

const ROOT = resolve(process.cwd());
const DEV_URL = "http://127.0.0.1:8080";

async function isHealthy(url) {
  try {
    const res = await fetch(`${url}/api/health/ready`);
    return res.ok;
  } catch {
    return false;
  }
}

async function main() {
  const tscBin = join(ROOT, "node_modules", "typescript", "bin", "tsc");
  await new Promise((resolvePromise, rejectPromise) => {
    const comp = spawn(process.execPath, [tscBin, "-p", "electron/tsconfig.json"], {
      cwd: ROOT,
      stdio: "inherit",
    });
    comp.on("error", rejectPromise);
    comp.on("exit", (code) => (code === 0 ? resolvePromise() : rejectPromise(new Error("tsc failed"))));
  });

  let devChild = null;
  if (!(await isHealthy(DEV_URL))) {
    console.log("[desktop-dev] Starting Vite dev server on :8080...");
    const viteBin = join(ROOT, "node_modules", "vite", "bin", "vite.js");
    devChild = spawn(process.execPath, [viteBin, "dev", "--host", "0.0.0.0", "--port", "8080"], {
      cwd: ROOT,
      env: {
        ...mergeAppEnv(readAppEnv(ROOT), process.env),
        RAYON_NUM_THREADS: "1",
        NODE_OPTIONS: "--max-old-space-size=1024",
      },
      stdio: "inherit",
    });
    const deadline = Date.now() + 45_000;
    while (Date.now() < deadline) {
      if (await isHealthy(DEV_URL)) break;
      await new Promise((r) => setTimeout(r, 400));
    }
  }

  const electronDistDir = join(ROOT, "node_modules", "electron", "dist");
  const electronExe =
    process.platform === "win32"
      ? join(electronDistDir, "electron.exe")
      : process.platform === "darwin"
        ? join(electronDistDir, "Electron.app", "Contents", "MacOS", "Electron")
        : join(electronDistDir, "electron");
  if (!existsSync(electronExe)) {
    throw new Error(`Electron binary missing at ${electronExe}`);
  }

  const cleanEnv = { ...process.env, NEXUS_DEV_SERVER_URL: DEV_URL };
  delete cleanEnv.ELECTRON_RUN_AS_NODE;

  await new Promise((resolvePromise) => {
    const appChild = spawn(electronExe, [ROOT], {
      cwd: ROOT,
      env: cleanEnv,
      stdio: "inherit",
    });
    appChild.on("exit", () => resolvePromise());
  });

  if (devChild) {
    devChild.kill("SIGTERM");
  }
}

main().catch((err) => {
  console.error("[desktop-dev] Failed:", err);
  process.exit(1);
});
