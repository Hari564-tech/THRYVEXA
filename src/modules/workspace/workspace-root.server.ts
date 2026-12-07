import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, normalize, parse, resolve } from "node:path";

export class WorkspaceRootError extends Error {
  readonly status = 400;
  constructor(message: string) {
    super(message);
    this.name = "WorkspaceRootError";
  }
}

interface DesktopWorkspaceState {
  activeWorkspacePath?: string;
  recentWorkspaces?: Array<{ path: string; name: string; lastOpenedAt: string }>;
  onboardingCompleted?: boolean;
  windowBounds?: {
    x?: number;
    y?: number;
    width: number;
    height: number;
    isMaximized?: boolean;
  };
}

export function isDesktopMode(): boolean {
  return process.env.NEXUS_DESKTOP === "1";
}

function getStateFilePath(): string | null {
  const explicit = process.env.NEXUS_WORKSPACE_STATE_FILE?.trim();
  if (explicit) return explicit;
  const userData = process.env.NEXUS_USER_DATA_DIR?.trim();
  if (userData) return join(userData, "desktop-state.json");
  return null;
}

function readDesktopState(): DesktopWorkspaceState {
  const file = getStateFilePath();
  if (!file || !existsSync(file)) return {};
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as DesktopWorkspaceState)
      : {};
  } catch {
    return {};
  }
}

function writeDesktopState(next: DesktopWorkspaceState): void {
  const file = getStateFilePath();
  if (!file) return;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(next, null, 2), "utf8");
}

function isBlockedSystemDirectory(targetAbs: string): boolean {
  const norm = normalize(targetAbs).replace(/[\\/]+$/, "");
  const root = parse(norm).root.replace(/[\\/]+$/, "");
  if (!norm || norm.toLowerCase() === root.toLowerCase()) return true;

  if (process.platform === "win32") {
    const lower = norm.toLowerCase();
    const blockedPrefixes = [
      process.env.WINDIR?.toLowerCase(),
      process.env.SystemRoot?.toLowerCase(),
      process.env.ProgramFiles?.toLowerCase(),
      process.env["ProgramFiles(x86)"]?.toLowerCase(),
    ].filter((v): v is string => Boolean(v));
    for (const prefix of blockedPrefixes) {
      if (lower === prefix || lower.startsWith(`${prefix}\\`)) {
        return true;
      }
    }
  } else {
    const blockedPosix = ["/", "/bin", "/boot", "/dev", "/etc", "/lib", "/proc", "/sbin", "/sys", "/usr", "/System"];
    if (blockedPosix.includes(norm) || norm.startsWith("/System/")) {
      return true;
    }
  }

  const installDir = process.env.NEXUS_INSTALL_DIR?.trim();
  if (installDir) {
    const installNorm = normalize(resolve(installDir)).replace(/[\\/]+$/, "").toLowerCase();
    const candidateLower = norm.toLowerCase();
    if (candidateLower === installNorm || candidateLower.startsWith(`${installNorm}${process.platform === "win32" ? "\\" : "/"}`)) {
      return true;
    }
  }

  return false;
}

export function validateWorkspaceDirectory(candidatePath: string): string {
  if (typeof candidatePath !== "string" || !candidatePath.trim()) {
    throw new WorkspaceRootError("Workspace path cannot be empty.");
  }
  if (!isAbsolute(candidatePath.trim())) {
    throw new WorkspaceRootError("Workspace path must be an absolute directory path.");
  }
  const resolved = resolve(candidatePath.trim());
  if (!existsSync(resolved)) {
    throw new WorkspaceRootError(`Workspace directory does not exist: ${resolved}`);
  }
  const st = statSync(resolved);
  if (!st.isDirectory()) {
    throw new WorkspaceRootError(`Selected workspace path is not a folder: ${resolved}`);
  }
  if (isBlockedSystemDirectory(resolved)) {
    throw new WorkspaceRootError("System or application installation folders cannot be opened as a writable workspace.");
  }
  return resolved;
}

export function ensureStarterWorkspace(): string {
  const configuredDefault = process.env.NEXUS_DEFAULT_WORKSPACE_DIR?.trim();
  const userData = process.env.NEXUS_USER_DATA_DIR?.trim();
  const starterDir =
    configuredDefault ||
    (userData ? join(userData, "workspaces", "starter-workspace") : process.cwd());

  if (starterDir !== process.cwd()) {
    mkdirSync(starterDir, { recursive: true });
    const readme = join(starterDir, "README.md");
    if (!existsSync(readme)) {
      writeFileSync(
        readme,
        `# NEXUS IDE Starter Workspace\n\nWelcome to **NEXUS IDE** by **Traya Yukti Core**.\n\n- Use **Open Folder** in the Explorer or **File -> Open Folder...** to open any local repository.\n- Or start building directly inside this managed workspace.\n`,
        "utf8",
      );
    }
  }
  return resolve(starterDir);
}

/**
 * Returns the active workspace root directory for IDE file, Git, runner, and agent operations.
 * In web/multi-tenant server mode, always confines operations to `process.cwd()` (or `NEXUS_WORKSPACE_ROOT`).
 * In desktop mode (`NEXUS_DESKTOP=1`), resolves the persisted user-selected folder or starter workspace.
 */
export function resolveActiveWorkspaceRoot(): string {
  if (!isDesktopMode()) {
    const pinned = process.env.NEXUS_WORKSPACE_ROOT?.trim();
    return pinned ? resolve(pinned) : process.cwd();
  }

  const state = readDesktopState();
  if (state.activeWorkspacePath) {
    try {
      return validateWorkspaceDirectory(state.activeWorkspacePath);
    } catch {
      /* fallback cleanly if previous folder was removed or renamed */
    }
  }

  const envActive = process.env.NEXUS_ACTIVE_WORKSPACE_DIR?.trim();
  if (envActive) {
    try {
      return validateWorkspaceDirectory(envActive);
    } catch {
      /* fallback */
    }
  }

  return ensureStarterWorkspace();
}

export function setActiveDesktopWorkspaceRoot(folderPath: string): {
  activeWorkspacePath: string;
  rootName: string;
  recentWorkspaces: Array<{ path: string; name: string; lastOpenedAt: string }>;
} {
  if (!isDesktopMode()) {
    throw new WorkspaceRootError("Workspace folder switching is only available in NEXUS IDE Desktop.");
  }
  const validated = validateWorkspaceDirectory(folderPath);
  const state = readDesktopState();
  const name = basename(validated) || validated;
  const now = new Date().toISOString();
  const existingRecent = Array.isArray(state.recentWorkspaces) ? state.recentWorkspaces : [];
  const nextRecent = [
    { path: validated, name, lastOpenedAt: now },
    ...existingRecent.filter((entry) => entry.path.toLowerCase() !== validated.toLowerCase()),
  ].slice(0, 12);

  writeDesktopState({
    ...state,
    activeWorkspacePath: validated,
    recentWorkspaces: nextRecent,
  });
  process.env.NEXUS_ACTIVE_WORKSPACE_DIR = validated;
  return {
    activeWorkspacePath: validated,
    rootName: name,
    recentWorkspaces: nextRecent,
  };
}

export function getActiveWorkspaceDisplayName(root = resolveActiveWorkspaceRoot()): string {
  return basename(root) || root || "NEXUS Workspace";
}
