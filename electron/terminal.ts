import { type BrowserWindow, ipcMain } from "electron";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

const MAX_RING_LINES = 500;

interface DesktopTerminalSession {
  id: string;
  title: string;
  cwd: string;
  shell: string;
  status: "running" | "exited";
  exitCode: number | null;
  child: ChildProcessWithoutNullStreams | null;
  lines: string[];
  partialLine: string;
  createdAt: number;
}

const sessions = new Map<string, DesktopTerminalSession>();

function scrubbedEnv(): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue;
    if (
      /(?:API_KEY|SECRET|TOKEN|PASSWORD|DATABASE_URL|AUTH_|LD_PRELOAD|DYLD_INSERT_LIBRARIES|NODE_OPTIONS)/i.test(
        k,
      )
    ) {
      continue;
    }
    out[k] = v;
  }
  out.TERM = out.TERM || "xterm-256color";
  out.FORCE_COLOR = "1";
  return out;
}

function appendRingOutput(session: DesktopTerminalSession, text: string): void {
  const combined = session.partialLine + text;
  const parts = combined.split(/\r?\n/);
  session.partialLine = parts.pop() ?? "";
  for (const line of parts) {
    session.lines.push(line);
  }
  if (session.lines.length > MAX_RING_LINES) {
    session.lines.splice(0, session.lines.length - MAX_RING_LINES);
  }
}

function defaultShellSpec(): { bin: string; args: string[] } {
  if (process.platform === "win32") {
    const pwsh = "powershell.exe";
    return { bin: pwsh, args: ["-NoLogo", "-NoProfile"] };
  }
  const sh = process.env.SHELL?.trim() || "/bin/bash";
  if (existsSync(sh)) {
    return { bin: sh, args: ["-i"] };
  }
  return { bin: "/bin/sh", args: [] };
}

function toSummary(s: DesktopTerminalSession) {
  return {
    id: s.id,
    title: s.title,
    cwd: s.cwd,
    shell: s.shell,
    status: s.status,
    exitCode: s.exitCode,
    createdAt: s.createdAt,
  };
}

export function shutdownDesktopTerminals(): void {
  for (const session of sessions.values()) {
    if (session.child && session.status === "running") {
      try {
        session.child.stdin.end();
      } catch {
        /* ignore */
      }
      try {
        session.child.kill("SIGTERM");
      } catch {
        /* ignore */
      }
      session.status = "exited";
    }
  }
  sessions.clear();
}

export function registerTerminalIpc(
  getMainWindow: () => BrowserWindow | null,
  getDefaultCwd: () => string,
): void {
  const send = (channel: string, payload: unknown) => {
    const win = getMainWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send(channel, payload);
    }
  };

  ipcMain.handle(
    "thryvexa:terminal-create",
    (_event, opts?: { title?: string; cwd?: string }) => {
      const requestedCwd = opts?.cwd?.trim();
      const cwd =
        requestedCwd && existsSync(resolve(requestedCwd))
          ? resolve(requestedCwd)
          : getDefaultCwd();
      const { bin, args } = defaultShellSpec();
      const id = `dterm_${randomUUID().slice(0, 8)}`;
      const title = opts?.title?.trim() || `Terminal ${sessions.size + 1}`;

      const child = spawn(bin, args, {
        cwd,
        env: scrubbedEnv(),
        shell: false,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });

      const session: DesktopTerminalSession = {
        id,
        title,
        cwd,
        shell: bin,
        status: "running",
        exitCode: null,
        child,
        lines: [],
        partialLine: "",
        createdAt: Date.now(),
      };
      sessions.set(id, session);

      const handleChunk = (channel: "stdout" | "stderr", buf: Buffer) => {
        const text = buf.toString("utf8");
        appendRingOutput(session, text);
        send("thryvexa:terminal-data", { id, channel, text });
      };

      child.stdout.on("data", (d: Buffer) => handleChunk("stdout", d));
      child.stderr.on("data", (d: Buffer) => handleChunk("stderr", d));
      child.on("close", (code) => {
        session.status = "exited";
        session.exitCode = code;
        session.child = null;
        if (session.partialLine) {
          session.lines.push(session.partialLine);
          session.partialLine = "";
        }
        send("thryvexa:terminal-exit", { id, exitCode: code });
      });

      return { ok: true, session: toSummary(session) };
    },
  );

  ipcMain.handle(
    "thryvexa:terminal-write",
    (_event, payload: { id: string; input: string }) => {
      const session = sessions.get(String(payload?.id ?? ""));
      if (!session || !session.child || session.status !== "running") {
        return { ok: false, error: "Terminal session is not running." };
      }
      session.child.stdin.write(String(payload?.input ?? ""));
      return { ok: true };
    },
  );

  ipcMain.handle("thryvexa:terminal-read", (_event, id: string) => {
    const session = sessions.get(String(id ?? ""));
    if (!session) {
      return { ok: false, error: "Terminal session not found." };
    }
    return {
      ok: true,
      session: toSummary(session),
      lines: session.partialLine ? [...session.lines, session.partialLine] : [...session.lines],
    };
  });

  ipcMain.handle("thryvexa:terminal-list", () => ({
    ok: true,
    sessions: Array.from(sessions.values()).map(toSummary),
  }));

  ipcMain.handle("thryvexa:terminal-close", (_event, id: string) => {
    const session = sessions.get(String(id ?? ""));
    if (!session) return { ok: false, error: "Terminal session not found." };
    if (session.child && session.status === "running") {
      try {
        session.child.stdin.end();
      } catch {
        /* ignore */
      }
      try {
        session.child.kill("SIGTERM");
      } catch {
        /* ignore */
      }
    }
    sessions.delete(session.id);
    return { ok: true };
  });
}
