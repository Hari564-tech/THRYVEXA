#!/usr/bin/env node
/**
 * End-to-end verification of the ACTUAL packaged Electron executable
 * (`dist-electron/win-unpacked/NEXUS IDE.exe` on Windows) with an isolated userData
 * sandbox directory and NO external dev server.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { _electron as electron } from "playwright";

const ROOT = resolve(process.cwd());
const PACKAGED_EXE =
  process.platform === "win32"
    ? join(ROOT, "dist-electron", "win-unpacked", "THRYVEXA.exe")
    : process.platform === "darwin"
      ? join(ROOT, "dist-electron", "mac", "THRYVEXA.app", "Contents", "MacOS", "THRYVEXA")
      : join(ROOT, "dist-electron", "linux-unpacked", "thryvexa-desktop");

const VERIFY_HOME = join(ROOT, "screenshots", "desktop-verify-sandbox");
const APPDATA_DIR = join(VERIFY_HOME, "AppData", "Roaming");
const LOCALAPPDATA_DIR = join(VERIFY_HOME, "AppData", "Local");
const TMP_DIR = join(VERIFY_HOME, "Tmp");
const CUSTOM_WORKSPACE_DIR = join(VERIFY_HOME, "CustomProject");

function isPidAlive(pid) {
  if (!pid || typeof pid !== "number") return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitForMainIdeWindow(appInstance, timeoutMs = 45_000) {
  let capturedSplash = false;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    for (const win of appInstance.windows()) {
      const url = win.url();
      if (!capturedSplash && url.includes("splash.html")) {
        capturedSplash = true;
        await new Promise((r) => setTimeout(r, 950));
        await win.screenshot({ path: join(ROOT, "screenshots", "desktop-0-splash.png") }).catch(() => {});
      }
      if (url.startsWith("http://127.0.0.1:")) {
        return win;
      }
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  const urls = appInstance.windows().map((w) => w.url());
  throw new Error(`Main HTTP IDE window did not appear within ${timeoutMs}ms. Open windows: ${JSON.stringify(urls)}`);
}

async function launchPackagedApp(extraEnv = {}) {
  const env = {
    ...process.env,
    THRYVEXA_USER_DATA_DIR: join(APPDATA_DIR, "THRYVEXA"),
    APPDATA: APPDATA_DIR,
    LOCALAPPDATA: LOCALAPPDATA_DIR,
    USERPROFILE: VERIFY_HOME,
    HOME: VERIFY_HOME,
    TEMP: TMP_DIR,
    TMP: TMP_DIR,
    ...extraEnv,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NEXUS_DEV_SERVER_URL;

  return electron.launch({
    executablePath: PACKAGED_EXE,
    env,
    timeout: 45_000,
  });
}

async function main() {
  if (!existsSync(PACKAGED_EXE)) {
    throw new Error(`Packaged executable missing at ${PACKAGED_EXE}. Run "npm run desktop:dist" first.`);
  }

  rmSync(VERIFY_HOME, { recursive: true, force: true });
  mkdirSync(APPDATA_DIR, { recursive: true });
  mkdirSync(LOCALAPPDATA_DIR, { recursive: true });
  mkdirSync(TMP_DIR, { recursive: true });
  mkdirSync(CUSTOM_WORKSPACE_DIR, { recursive: true });
  writeFileSync(
    join(CUSTOM_WORKSPACE_DIR, "hello-desktop.ts"),
    'export const greeting = "NEXUS IDE Standalone Desktop";\n',
    "utf8",
  );

  const consoleErrors = [];
  const pageErrors = [];
  let backendPidFirstLaunch = null;

  console.log("[desktop-verify] 1. Launching packaged executable (first launch)...");
  const app1 = await launchPackagedApp();
  try {
    const win1 = await waitForMainIdeWindow(app1, 50_000);
    win1.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    win1.on("pageerror", (err) => pageErrors.push(err.message));

    await win1.waitForLoadState("networkidle").catch(() => {});
    const url1 = win1.url();
    console.log(`[desktop-verify] Main window loaded URL: ${url1}`);
    assert.match(url1, /^http:\/\/127\.0\.0\.1:\d+\//);

    // Check onboarding modal appears on first run
    const onboardingHeading = win1.getByText("Welcome to THRYVEXA");
    await onboardingHeading.waitFor({ state: "visible", timeout: 15_000 });
    await win1.screenshot({ path: join(ROOT, "screenshots", "desktop-1-onboarding.png") });

    // Verify bridge info via window.nexusDesktop
    const info = await win1.evaluate(async () => {
      return window.nexusDesktop?.getInfo() ?? null;
    });
    assert.ok(info && info.isDesktop === true, "window.nexusDesktop bridge must be exposed");
    assert.equal(info.packaged, true, "App must report packaged=true");
    assert.ok(info.backendPid && info.backendPid > 0, "Embedded backend PID must exist");
    backendPidFirstLaunch = info.backendPid;
    console.log(`[desktop-verify] Packaged info verified: v${info.version}, backendPid=${info.backendPid}, userData=${info.userDataDir}`);

    // Complete onboarding tour
    await win1.getByRole("button", { name: "Skip tour" }).click();
    await onboardingHeading.waitFor({ state: "hidden", timeout: 8_000 });

    // Verify unauthenticated workspace gate & strict API isolation before sign-in (probe from Node to avoid synthetic browser 401 noise)
    await win1.getByRole("button", { name: "Sign In to THRYVEXA" }).waitFor({ state: "visible", timeout: 10_000 });
    await win1.screenshot({ path: join(ROOT, "screenshots", "desktop-1b-authgate.png") });
    const baseOrigin = new URL(url1).origin;
    const filesRes = await fetch(`${baseOrigin}/api/ide-files?action=tree`);
    const statusRes = await fetch(`${baseOrigin}/api/ide-status`);
    const statusJson = await statusRes.json();
    assert.equal(filesRes.status, 401, `Unauthenticated /api/ide-files must return 401, got ${filesRes.status}`);
    assert.equal(statusJson?.session?.authenticated ?? null, false, "Unauthenticated /api/ide-status must report authenticated=false");
    assert.equal(statusJson?.workspacePath ?? null, null, "Unauthenticated /api/ide-status must not leak workspacePath");

    // Note: folder selection via IPC + persisted state (pre-auth), then verify full authenticated flow below
    const switchPreAuth = await win1.evaluate(async (dir) => {
      const bridge = window.nexusDesktop;
      if (!bridge) return false;
      const res = await bridge.setActiveWorkspace(dir);
      return Boolean(res.ok);
    }, CUSTOM_WORKSPACE_DIR);
    assert.equal(switchPreAuth, true, "Pre-auth IPC folder selection must succeed");
    // Sign up a real local desktop account first!
    const signupStatus = await win1.evaluate(async () => {
      const email = `desktop.user@example.com`;
      const res = await fetch("/api/auth/sign-up/email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email,
          password: "DesktopUser!12345",
          name: "Desktop Engineer",
        }),
      });
      return { ok: res.ok, status: res.status };
    });
    assert.equal(signupStatus.ok, true, `Desktop local signup failed with ${signupStatus.status}`);

    // Create a persistent project & switch workspace folder while signed in
    const projectCreated = await win1.evaluate(async (dir) => {
      const wsRes = await fetch("/api/desktop/workspace", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: dir }),
      });
      if (!wsRes.ok) return { ok: false, step: "workspace", status: wsRes.status };

      const projRes = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Persisted Desktop App",
          description: "Verified inside packaged Electron EXE",
        }),
      });
      const projJson = await projRes.json();

      // Test restricted terminal runner using Electron's embedded node (ELECTRON_RUN_AS_NODE=1)
      const runnerRes = await fetch("/api/runner", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ command: "node -v" }),
      });
      const runnerJson = await runnerRes.json();

      const healthRes = await fetch("/api/health/ready");
      const healthJson = await healthRes.json();

      return {
        ok: true,
        projectId: projJson?.project?.id,
        runnerOk: runnerJson?.ok,
        runnerStdout: runnerJson?.stdout,
        healthOk: healthJson?.ok,
      };
    }, CUSTOM_WORKSPACE_DIR);

    assert.equal(projectCreated.ok, true, `Authenticated packaged actions failed: ${JSON.stringify(projectCreated)}`);
    assert.ok(projectCreated.projectId, "Created project ID missing");
    assert.equal(projectCreated.runnerOk, true, `Bundled Node runner failed: ${JSON.stringify(projectCreated)}`);
    assert.equal(projectCreated.healthOk, true, "Health ready failed");
    console.log(`[desktop-verify] Signed up, created project ${projectCreated.projectId}, runner node -v => ${String(projectCreated.runnerStdout).trim()}`);

    // Reload tree & open hello-desktop.ts from custom desktop workspace folder
    await win1.reload({ waitUntil: "networkidle" });
    await win1.getByText("hello-desktop.ts").first().waitFor({ state: "visible", timeout: 15_000 });
    await win1.getByText("hello-desktop.ts").first().click();
    await win1.getByText("NEXUS IDE Standalone Desktop").first().waitFor({ state: "visible", timeout: 15_000 });

    // Open Settings -> About THRYVEXA tab & Desktop & Updates tab
    await win1.getByRole("button", { name: "Settings" }).first().click();
    await win1.getByRole("button", { name: "About THRYVEXA" }).first().click();
    await win1.getByText("Build Beyond Limits.").first().waitFor({ state: "visible", timeout: 10_000 });
    await win1.screenshot({ path: join(ROOT, "screenshots", "desktop-2-about.png") });
    await win1.getByRole("button", { name: "Desktop & Updates" }).first().click();
    await win1.getByText("Desktop Runtime & Updates").waitFor({ state: "visible", timeout: 10_000 });
    await win1.screenshot({ path: join(ROOT, "screenshots", "desktop-2-settings.png") });
    // Close settings dialog
    await win1.keyboard.press("Escape");
  } finally {
    await app1.close();
  }

  // Wait briefly and assert backend child process terminated cleanly (no orphan!)
  await new Promise((r) => setTimeout(r, 1500));
  if (backendPidFirstLaunch && isPidAlive(backendPidFirstLaunch)) {
    if (process.platform === "win32") {
      try {
        execFileSync("taskkill", ["/pid", String(backendPidFirstLaunch), "/T", "/F"]);
      } catch {
        /* ignore */
      }
    }
    throw new Error(`Orphaned backend process detected after Electron close: PID ${backendPidFirstLaunch}`);
  }
  console.log("[desktop-verify] Confirmed embedded backend exited cleanly with zero orphan processes.");

  // Verify desktop logs & PGLite persistence files exist inside sandbox APPDATA
  const userDataRoot = join(APPDATA_DIR, "THRYVEXA");
  assert.equal(existsSync(join(userDataRoot, "logs", "main.log")), true, "main.log missing in userData");
  assert.equal(existsSync(join(userDataRoot, "data", "pglite")), true, "pglite data dir missing in userData");
  assert.equal(existsSync(join(userDataRoot, "auth", ".auth-dev-secret")), true, "persisted auth secret missing in userData");

  const stateJson = JSON.parse(readFileSync(join(userDataRoot, "desktop-state.json"), "utf8"));
  assert.equal(stateJson.onboardingCompleted, true, "onboardingCompleted was not persisted");

  console.log("[desktop-verify] 2. Relaunching packaged executable to verify persistence across restart...");
  const app2 = await launchPackagedApp();
  try {
    const win2 = await waitForMainIdeWindow(app2, 50_000);
    win2.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    win2.on("pageerror", (err) => pageErrors.push(err.message));

    await win2.waitForLoadState("networkidle").catch(() => {});

    // Verify onboarding does NOT reappear on second launch
    await new Promise((r) => setTimeout(r, 1200));
    const onboardingCount = await win2.getByText("Welcome to THRYVEXA").count();
    assert.equal(onboardingCount, 0, "Onboarding tour should stay dismissed on second launch");

    // Verify PGLite projects + workspace persisted across restart!
    const persistedCheck = await win2.evaluate(async () => {
      const projRes = await fetch("/api/projects");
      const projData = await projRes.json();
      const wsRes = await fetch("/api/desktop/workspace");
      const wsData = await wsRes.json();
      return {
        authenticated: projRes.ok,
        projects: projData?.projects ?? [],
        activeWorkspacePath: wsData?.activeWorkspacePath,
      };
    });

    assert.equal(persistedCheck.authenticated, true, "Session cookie did not persist across desktop relaunch");
    assert.ok(
      persistedCheck.projects.some((p) => p.name === "Persisted Desktop App"),
      `Created project missing after desktop restart: ${JSON.stringify(persistedCheck.projects)}`,
    );
    assert.equal(
      persistedCheck.activeWorkspacePath,
      CUSTOM_WORKSPACE_DIR,
      "Selected workspace folder did not persist across restart",
    );

    await win2.getByText("hello-desktop.ts").first().waitFor({ state: "visible", timeout: 15_000 });
    await win2.screenshot({ path: join(ROOT, "screenshots", "desktop-3-relaunch.png") });
    console.log("[desktop-verify] Restart persistence PASSED (session, project, custom folder, onboarding flag).");
  } finally {
    await app2.close();
  }

  assert.equal(pageErrors.length, 0, `Uncaught page errors observed: ${pageErrors.join(" | ")}`);
  const unexpectedConsoleErrors = consoleErrors.filter(
    (msg) => !msg.includes("grok.com/grok-app-builder/extensions.js"),
  );
  assert.equal(
    unexpectedConsoleErrors.length,
    0,
    `Unexpected console errors observed: ${unexpectedConsoleErrors.join(" | ")}`,
  );
  console.log(
    `[desktop-verify] Packaged desktop E2E PASSED. pageErrors=${pageErrors.length}, unexpectedConsoleErrors=${unexpectedConsoleErrors.length}, totalConsoleErrors=${consoleErrors.length}`,
  );
  if (consoleErrors.length > 0) {
    console.log("[desktop-verify] All console errors:", consoleErrors);
  }
}

main().catch((err) => {
  console.error("[desktop-verify] FAILED:", err);
  process.exit(1);
});
