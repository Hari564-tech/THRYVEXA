import { app } from "electron";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { ensureDesktopDirectories, loadDesktopState, logDesktopLine } from "./state";
import { resolveOrInitDesktopVaultSecret } from "./vault";

export interface BackendStatus {
  running: boolean;
  ready: boolean;
  url: string | null;
  port: number | null;
  pid: number | null;
  lastError: string | null;
  externalDevServer: boolean;
}

function allocateFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close(() => reject(new Error("Failed to allocate loopback port.")));
        return;
      }
      const { port } = addr;
      srv.close((closeErr) => {
        if (closeErr) reject(closeErr);
        else resolve(port);
      });
    });
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export class DesktopBackendManager {
  private child: ChildProcess | null = null;
  private port: number | null = null;
  private url: string | null = null;
  private ready = false;
  private stopping = false;
  private lastError: string | null = null;
  private outputRing: string[] = [];
  private crashTimestamps: number[] = [];
  private onUnexpectedExit?: (errorMessage: string) => void;
  private onStatusMessage?: (msg: string) => void;
  private onBeforeStop?: () => void | Promise<void>;

  constructor(opts?: {
    onUnexpectedExit?: (errorMessage: string) => void;
    onStatusMessage?: (msg: string) => void;
    onBeforeStop?: () => void | Promise<void>;
  }) {
    this.onUnexpectedExit = opts?.onUnexpectedExit;
    this.onStatusMessage = opts?.onStatusMessage;
    this.onBeforeStop = opts?.onBeforeStop;
  }

  getStatus(): BackendStatus {
    return {
      running: Boolean(this.child && this.child.exitCode === null),
      ready: this.ready,
      url: this.url,
      port: this.port,
      pid: this.child?.pid ?? null,
      lastError: this.lastError,
      externalDevServer: Boolean(process.env.NEXUS_DEV_SERVER_URL?.trim()),
    };
  }

  getDiagnosticTail(): string {
    if (this.outputRing.length === 0) {
      return this.lastError ?? "No backend output recorded.";
    }
    return this.outputRing.slice(-25).join("\n");
  }

  private pushOutput(chunk: string): void {
    const lines = chunk
      .split(/\r?\n/)
      .map((l) => l.trimEnd())
      .filter(Boolean);
    for (const line of lines) {
      this.outputRing.push(line);
      if (this.outputRing.length > 60) {
        this.outputRing.shift();
      }
      logDesktopLine("BACKEND", line);
    }
  }

  private resolveBackendArtifacts(): {
    serverEntry: string;
    backendCwd: string;
    pgliteAssetsDir: string;
  } {
    const appPath = app.getAppPath();
    const candidates = app.isPackaged
      ? [join(process.resourcesPath, "backend", "server", "index.mjs")]
      : [
          join(appPath, ".desktop-output", "server", "index.mjs"),
          join(process.cwd(), ".desktop-output", "server", "index.mjs"),
        ];

    const serverEntry = candidates.find((p) => existsSync(p));
    if (!serverEntry) {
      throw new Error(
        `Built desktop backend entrypoint not found. Checked:\n${candidates.join("\n")}\nRun "npm run desktop:build-app" first.`,
      );
    }

    const backendCwd = dirname(dirname(serverEntry));
    const pgliteCandidates = app.isPackaged
      ? [
          join(process.resourcesPath, "pglite"),
          join(process.resourcesPath, "app.asar.unpacked", "node_modules", "@electric-sql", "pglite", "dist"),
        ]
      : [
          join(appPath, "node_modules", "@electric-sql", "pglite", "dist"),
          join(process.cwd(), "node_modules", "@electric-sql", "pglite", "dist"),
        ];
    const pgliteAssetsDir = pgliteCandidates.find((p) => existsSync(p)) ?? pgliteCandidates[0];

    return { serverEntry, backendCwd, pgliteAssetsDir };
  }

  private ensureStarterWorkspaceFiles(starterDir: string): void {
    mkdirSync(starterDir, { recursive: true });
    const readme = join(starterDir, "README.md");
    if (!existsSync(readme)) {
      writeFileSync(
        readme,
        `# THRYVEXA Starter Workspace\n\nWelcome to **THRYVEXA** by **Traya Yukti Core**.\n\n- Click **Open Folder** in Explorer (or **File -> Open Folder...**) to open any local project.\n- Use **Settings** to configure Ollama, OpenRouter BYOK, Groq, Anthropic, OpenAI, or Gemini.\n`,
        "utf8",
      );
    }
  }

  async start(): Promise<string> {
    this.stopping = false;
    this.lastError = null;
    const paths = ensureDesktopDirectories();
    this.ensureStarterWorkspaceFiles(paths.defaultWorkspaceDir);
    const vaultResolution = resolveOrInitDesktopVaultSecret(paths.userDataDir);
    logDesktopLine("VAULT", `Desktop vault initialized (backend=${vaultResolution.backend})`);

    const externalUrl = process.env.NEXUS_DEV_SERVER_URL?.trim();
    if (externalUrl) {
      this.onStatusMessage?.("Connecting to THRYVEXA dev server...");
      this.url = externalUrl.replace(/\/+$/, "");
      this.port = Number(new URL(this.url).port) || 8080;
      const ok = await this.waitForHealth(this.url, 35_000);
      if (!ok) {
        this.lastError = `Timed out waiting for external dev server at ${this.url}/api/health/ready`;
        throw new Error(this.lastError);
      }
      this.ready = true;
      return this.url;
    }

    const { serverEntry, backendCwd, pgliteAssetsDir } = this.resolveBackendArtifacts();
    const port = await allocateFreePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    this.port = port;
    this.url = baseUrl;
    this.ready = false;

    const state = loadDesktopState();
    const initialWorkspace =
      state.activeWorkspacePath && existsSync(state.activeWorkspacePath)
        ? state.activeWorkspacePath
        : paths.defaultWorkspaceDir;

    this.onStatusMessage?.(`Starting local backend on loopback port ${port}...`);
    logDesktopLine("MAIN", `Spawning desktop backend entry=${serverEntry} port=${port}`);

    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
      NODE_ENV: "production",
      NEXUS_DESKTOP: "1",
      THRYVEXA_DESKTOP: "1",
      THRYVEXA_VAULT_SECRET: vaultResolution.secret,
      THRYVEXA_VAULT_BACKEND: vaultResolution.backend,
      NEXUS_USER_DATA_DIR: paths.userDataDir,
      NEXUS_AUTH_DATA_DIR: paths.authDataDir,
      NEXUS_WORKSPACE_STATE_FILE: paths.stateFile,
      NEXUS_DEFAULT_WORKSPACE_DIR: paths.defaultWorkspaceDir,
      NEXUS_ACTIVE_WORKSPACE_DIR: initialWorkspace,
      NEXUS_INSTALL_DIR: dirname(process.execPath),
      NEXUS_PGLITE_ASSETS_DIR: pgliteAssetsDir,
      PGLITE_DATA_DIR: paths.pgliteDataDir,
      HOST: "127.0.0.1",
      PORT: String(port),
      NITRO_HOST: "127.0.0.1",
      NITRO_PORT: String(port),
      BETTER_AUTH_URL: baseUrl,
      VITE_AUTH_ENABLED: process.env.VITE_AUTH_ENABLED ?? "true",
      NODE_OPTIONS: process.env.NODE_OPTIONS || "--max-old-space-size=1024",
    };

    const child = spawn(process.execPath, [serverEntry], {
      cwd: backendCwd,
      env: childEnv,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    this.child = child;

    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (d: string) => this.pushOutput(d));
    child.stderr?.on("data", (d: string) => this.pushOutput(d));

    child.on("exit", (code, signal) => {
      const wasExpected = this.stopping;
      this.child = null;
      this.ready = false;
      const msg = `Backend exited unexpectedly (code=${String(code)}, signal=${String(signal)}).`;
      logDesktopLine("MAIN", wasExpected ? `Backend stopped cleanly (code=${String(code)}).` : msg);
      if (!wasExpected) {
        this.lastError = `${msg}\n\n${this.getDiagnosticTail()}`;
        this.onUnexpectedExit?.(this.lastError);
      }
    });

    this.onStatusMessage?.("Initializing local database & AI gateway...");
    const healthy = await this.waitForHealth(baseUrl, 40_000, child);
    if (!healthy) {
      const detail = this.lastError || `Backend did not pass /api/health/ready within 40s.\n\n${this.getDiagnosticTail()}`;
      this.lastError = detail;
      await this.stop();
      throw new Error(detail);
    }

    this.ready = true;
    logDesktopLine("MAIN", `Desktop backend ready at ${baseUrl}`);
    return baseUrl;
  }

  private async waitForHealth(baseUrl: string, timeoutMs: number, child?: ChildProcess): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (child && child.exitCode !== null) {
        return false;
      }
      try {
        const controller = new AbortController();
        const t = setTimeout(() => controller.abort(), 5000);
        const res = await fetch(`${baseUrl}/api/health/ready`, {
          method: "GET",
          signal: controller.signal,
          headers: { Accept: "application/json" },
        });
        clearTimeout(t);
        if (res.ok) {
          const data = (await res.json().catch(() => null)) as { ok?: boolean } | null;
          if (data?.ok) return true;
        }
      } catch {
        /* still booting */
      }
      await sleep(250);
    }
    return false;
  }

  canAutoRestart(): boolean {
    const now = Date.now();
    this.crashTimestamps = this.crashTimestamps.filter((ts) => now - ts < 60_000);
    if (this.crashTimestamps.length >= 2) {
      return false;
    }
    this.crashTimestamps.push(now);
    return true;
  }

  async restart(): Promise<string> {
    await this.stop();
    return this.start();
  }

  async stop(): Promise<void> {
    this.stopping = true;
    this.ready = false;
    try {
      await this.onBeforeStop?.();
    } catch {
      /* ignore cleanup hook errors */
    }
    const child = this.child;
    if (!child || child.exitCode !== null) {
      this.child = null;
      return;
    }
    const pid = child.pid;
    try {
      // Triggers Nitro's SIGTERM listener (shutdownAllMcpProcesses) for clean stdio MCP teardown.
      child.kill("SIGTERM");
    } catch {
      /* ignore */
    }

    const exitedCleanly = await new Promise<boolean>((resolve) => {
      if (child.exitCode !== null) {
        resolve(true);
        return;
      }
      const timer = setTimeout(() => resolve(false), 2200);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve(true);
      });
    });

    if (!exitedCleanly && pid) {
      if (process.platform === "win32") {
        await new Promise<void>((resolve) => {
          execFile("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true }, () => resolve());
        });
      } else {
        try {
          child.kill("SIGKILL");
        } catch {
          /* ignore */
        }
      }
    }

    this.child = null;
  }
}
