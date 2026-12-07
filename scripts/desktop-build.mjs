#!/usr/bin/env node
/**
 * Builds both the standalone Nitro `node-server` desktop backend + static client
 * into `.desktop-output/` and compiles `electron/*.ts` + HTML pages into `dist-electron-main/`.
 * Optionally passes `--launch` to run the unpackaged desktop binary immediately.
 */
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { build as rolldownBuild } from "rolldown";
import { mergeAppEnv, readAppEnv } from "./with-app-env.mjs";

const ROOT = resolve(process.cwd());
const DESKTOP_OUT = join(ROOT, ".desktop-output");
const MAIN_OUT = join(ROOT, "dist-electron-main");

function runNodeScript(binPath, args, envOverrides = {}) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [binPath, ...args], {
      cwd: ROOT,
      env: {
        ...mergeAppEnv(readAppEnv(ROOT), process.env),
        RAYON_NUM_THREADS: process.env.RAYON_NUM_THREADS || "1",
        NODE_OPTIONS: process.env.NODE_OPTIONS || "--max-old-space-size=2048",
        ...envOverrides,
      },
      stdio: "inherit",
    });
    child.on("error", rejectPromise);
    child.on("exit", (code) => {
      if (code === 0) resolvePromise();
      else rejectPromise(new Error(`Command ${binPath} ${args.join(" ")} exited with code ${String(code)}`));
    });
  });
}

async function main() {
  const launchAfter = process.argv.includes("--launch");

  if (!existsSync(join(ROOT, "build", "icon.ico")) || !existsSync(join(ROOT, "build", "icon.png"))) {
    console.log("[desktop-build] Generating desktop brand icons...");
    await runNodeScript(join(ROOT, "scripts", "generate-desktop-icons.mjs"), []);
  }

  console.log("[desktop-build] Cleaning previous .desktop-output & dist-electron-main...");
  rmSync(DESKTOP_OUT, { recursive: true, force: true });
  rmSync(MAIN_OUT, { recursive: true, force: true });

  console.log("[desktop-build] Building standalone Vite + Nitro node-server bundle...");
  const viteBin = join(ROOT, "node_modules", "vite", "bin", "vite.js");
  await runNodeScript(viteBin, ["build", "--config", "vite.desktop.config.ts"], {
    NITRO_PRESET: "node-server",
    VITE_AUTH_ENABLED: process.env.VITE_AUTH_ENABLED ?? "true",
  });

  if (!existsSync(join(DESKTOP_OUT, "server", "index.mjs"))) {
    throw new Error("Expected .desktop-output/server/index.mjs after desktop Vite/Nitro build.");
  }

  // Never double-bundle Electron build/runtime binaries inside the embedded server payload
  // Keep playwright / playwright-core (pure JS drivers, ~18 MB) so in-app Browser QA works in packaged desktop
  for (const redundantPkg of [
    "electron",
    "@electron",
    "@electron-internal",
    "electron-builder",
  ]) {
    rmSync(join(DESKTOP_OUT, "server", "node_modules", redundantPkg), {
      recursive: true,
      force: true,
    });
  }

  console.log("[desktop-build] Typechecking and bundling Electron main & preload...");
  const tscBin = join(ROOT, "node_modules", "typescript", "bin", "tsc");
  await runNodeScript(tscBin, ["-p", "electron/tsconfig.json", "--noEmit"]);

  mkdirSync(MAIN_OUT, { recursive: true });
  await rolldownBuild({
    input: join(ROOT, "electron", "main.ts"),
    platform: "node",
    external: ["electron", /^node:/],
    output: {
      file: join(MAIN_OUT, "main.js"),
      format: "cjs",
      inlineDynamicImports: true,
    },
  });
  await rolldownBuild({
    input: join(ROOT, "electron", "preload.ts"),
    platform: "node",
    external: ["electron", /^node:/],
    output: {
      file: join(MAIN_OUT, "preload.js"),
      format: "cjs",
      inlineDynamicImports: true,
    },
  });

  // Root package.json sets "type": "module"; mark compiled CommonJS output explicitly
  writeFileSync(
    join(MAIN_OUT, "package.json"),
    JSON.stringify({ type: "commonjs" }, null, 2),
    "utf8",
  );

  // Copy Electron splash, recovery static HTML pages, and Thryvexa logo alongside compiled main.js
  const pagesSrc = join(ROOT, "electron", "pages");
  const pagesDst = join(MAIN_OUT, "pages");
  mkdirSync(dirname(pagesDst), { recursive: true });
  cpSync(pagesSrc, pagesDst, { recursive: true });
  const thryvexaLogo = join(ROOT, "public", "thryvexa-logo.jpg");
  if (existsSync(thryvexaLogo)) {
    cpSync(thryvexaLogo, join(pagesDst, "thryvexa-logo.jpg"));
  }

  console.log("[desktop-build] Desktop app artifacts ready cleanly.");

  if (launchAfter) {
    const electronDistDir = join(ROOT, "node_modules", "electron", "dist");
    const electronExe =
      process.platform === "win32"
        ? join(electronDistDir, "electron.exe")
        : process.platform === "darwin"
          ? join(electronDistDir, "Electron.app", "Contents", "MacOS", "Electron")
          : join(electronDistDir, "electron");
    if (!existsSync(electronExe)) {
      throw new Error(`Electron binary not found at ${electronExe}`);
    }
    const cleanEnv = { ...process.env };
    delete cleanEnv.ELECTRON_RUN_AS_NODE;
    await new Promise((resolvePromise, rejectPromise) => {
      const child = spawn(electronExe, [ROOT], {
        cwd: ROOT,
        env: cleanEnv,
        stdio: "inherit",
      });
      child.on("error", rejectPromise);
      child.on("exit", () => resolvePromise());
    });
  }
}

main().catch((err) => {
  console.error("[desktop-build] Failed:", err);
  process.exit(1);
});
