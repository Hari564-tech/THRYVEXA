import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { getProjectForUser, type SqlClient } from "../projects/projects.server.ts";
import { isProtectedWorkspacePath, resolveSafeWorkspacePath } from "../security/path-guard.ts";
import { redactSecrets } from "../security/redact.ts";

const execFileAsync = promisify(execFile);

export class GitApprovalRequiredError extends Error {
  readonly status = 409;
  constructor(message: string) {
    super(message);
    this.name = "GitApprovalRequiredError";
  }
}

export class GitPolicyError extends Error {
  readonly status = 403;
  constructor(message: string) {
    super(message);
    this.name = "GitPolicyError";
  }
}

export interface GitChangedFile {
  status: string;
  path: string;
}

export interface GitPullRequestSummary {
  number: number;
  title: string;
  url: string;
  state: string;
}

export interface WorkspaceGitSnapshot {
  ok: boolean;
  branch: string;
  headSha: string;
  dirtyFiles: GitChangedFile[];
  diffStat: string;
  recentCommits: { sha: string; message: string; author: string; date: string }[];
  ghAuthenticated: boolean;
  pullRequests: GitPullRequestSummary[];
}

export interface ParsedDiffHunkLine {
  type: "context" | "add" | "del";
  content: string;
  oldLine?: number;
  newLine?: number;
}

export interface ParsedDiffHunk {
  header: string;
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  lines: ParsedDiffHunkLine[];
}

export interface ParsedUnifiedDiffFile {
  path: string;
  oldPath: string;
  newPath: string;
  operation: "create" | "modify" | "delete" | "rename";
  additions: number;
  deletions: number;
  hunks: ParsedDiffHunk[];
  rawPatch: string;
}

export interface ChangeSetFileDiffEntry {
  op: "create" | "write" | "patch" | "rename" | "delete";
  path: string;
  previousPath?: string;
  beforeContent: string | null;
  afterContent: string | null;
  beforeSha256: string | null;
  afterSha256: string | null;
  unifiedDiff: string;
}

function scrubbedGitEnv(): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!v) continue;
    if (/(?:API_KEY|SECRET|PASSWORD|DATABASE_URL|AUTH_)/i.test(k)) continue;
    out[k] = v;
  }
  return out;
}

async function runBin(
  bin: "git" | "gh",
  args: string[],
  cwd: string,
  timeoutMs = 15_000,
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  try {
    const res = await execFileAsync(bin, args, {
      cwd,
      env: scrubbedGitEnv(),
      timeout: timeoutMs,
      maxBuffer: 512 * 1024,
    });
    return {
      ok: true,
      stdout: redactSecrets(res.stdout ?? ""),
      stderr: redactSecrets(res.stderr ?? ""),
    };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    return {
      ok: false,
      stdout: redactSecrets(e.stdout ?? ""),
      stderr: redactSecrets(e.stderr || e.message || `${bin} execution failed.`),
    };
  }
}

export async function getWorkspaceGitStatus(workspaceRoot: string): Promise<WorkspaceGitSnapshot> {
  const [branchRes, shaRes, statusRes, diffRes, logRes, ghRes] = await Promise.all([
    runBin("git", ["rev-parse", "--abbrev-ref", "HEAD"], workspaceRoot),
    runBin("git", ["rev-parse", "--short", "HEAD"], workspaceRoot),
    runBin("git", ["status", "--porcelain=v1"], workspaceRoot),
    runBin("git", ["diff", "--stat"], workspaceRoot),
    runBin("git", ["log", "-n", "6", "--pretty=format:%h\t%s\t%an\t%ad", "--date=short"], workspaceRoot),
    runBin("gh", ["pr", "list", "--limit", "5", "--json", "number,title,url,state"], workspaceRoot, 8000),
  ]);

  const dirtyFiles: GitChangedFile[] = statusRes.stdout
    .split(/\r?\n/)
    .filter((l) => l.trim().length >= 3)
    .slice(0, 80)
    .map((line) => ({
      status: line.slice(0, 2).trim() || "M",
      path: line.slice(3).trim(),
    }));

  const recentCommits = logRes.stdout
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [sha, message, author, date] = line.split("\t");
      return {
        sha: sha || "",
        message: redactSecrets(message || ""),
        author: redactSecrets(author || ""),
        date: date || "",
      };
    });

  let ghAuthenticated = false;
  let pullRequests: GitPullRequestSummary[] = [];
  if (ghRes.ok && ghRes.stdout.trim().startsWith("[")) {
    ghAuthenticated = true;
    try {
      const parsed = JSON.parse(ghRes.stdout) as GitPullRequestSummary[];
      pullRequests = Array.isArray(parsed) ? parsed.slice(0, 10) : [];
    } catch {
      pullRequests = [];
    }
  }

  return {
    ok: branchRes.ok,
    branch: branchRes.stdout.trim() || "HEAD",
    headSha: shaRes.stdout.trim() || "0000000",
    dirtyFiles,
    diffStat: diffRes.stdout.trim(),
    recentCommits,
    ghAuthenticated,
    pullRequests,
  };
}

export async function createLocalGitCommit(options: {
  workspaceRoot: string;
  message: string;
  paths?: string[];
}): Promise<{ ok: boolean; commitSha?: string; output: string }> {
  const cleanMsg = options.message.replace(/[\r\n]+/g, " ").trim();
  if (!cleanMsg || cleanMsg.length < 3 || cleanMsg.length > 140) {
    throw new GitPolicyError("Commit message must be a single line between 3 and 140 characters.");
  }

  const targetPaths = options.paths?.length
    ? options.paths
    : (await getWorkspaceGitStatus(options.workspaceRoot)).dirtyFiles
        .map((f) => f.path)
        .filter((p) => !isProtectedWorkspacePath(p).protected);

  if (targetPaths.length === 0) {
    return { ok: false, output: "No non-protected dirty files available to stage." };
  }

  const safePaths: string[] = [];
  for (const p of targetPaths) {
    const safe = resolveSafeWorkspacePath(options.workspaceRoot, p);
    const prot = isProtectedWorkspacePath(safe.relativePath);
    if (prot.protected) {
      throw new GitPolicyError(`Refusing to commit protected path: ${safe.relativePath}`);
    }
    safePaths.push(safe.relativePath);
  }

  const addRes = await runBin("git", ["add", "--", ...safePaths], options.workspaceRoot);
  if (!addRes.ok) {
    return { ok: false, output: addRes.stderr || "git add failed." };
  }

  const commitRes = await runBin("git", ["commit", "-m", cleanMsg], options.workspaceRoot);
  if (!commitRes.ok) {
    return { ok: false, output: commitRes.stderr || commitRes.stdout || "git commit failed." };
  }

  const shaRes = await runBin("git", ["rev-parse", "--short", "HEAD"], options.workspaceRoot);
  return {
    ok: true,
    commitSha: shaRes.stdout.trim(),
    output: commitRes.stdout.trim() || `Committed ${shaRes.stdout.trim()}.`,
  };
}

export async function pushBranchWithApproval(options: {
  workspaceRoot: string;
  approved?: boolean;
}): Promise<{ ok: boolean; branch: string; output: string }> {
  const status = await getWorkspaceGitStatus(options.workspaceRoot);
  if (!options.approved) {
    throw new GitApprovalRequiredError(
      `Pushing branch "${status.branch}" to remote origin requires explicit human approval.`,
    );
  }
  const pushRes = await runBin("git", ["push", "-u", "origin", status.branch], options.workspaceRoot, 25_000);
  return {
    ok: pushRes.ok,
    branch: status.branch,
    output: (pushRes.stdout || pushRes.stderr || "").trim(),
  };
}

export async function createPullRequestWithApproval(options: {
  workspaceRoot: string;
  title: string;
  body?: string;
  approved?: boolean;
}): Promise<{ ok: boolean; url?: string; output: string }> {
  if (!options.approved) {
    throw new GitApprovalRequiredError("Creating a GitHub pull request requires explicit human approval.");
  }
  const cleanTitle = options.title.replace(/[\r\n]+/g, " ").trim();
  if (cleanTitle.length < 4 || cleanTitle.length > 140) {
    throw new GitPolicyError("Pull request title must be between 4 and 140 characters.");
  }
  const prRes = await runBin(
    "gh",
    ["pr", "create", "--title", cleanTitle, "--body", (options.body ?? "").trim() || "Automated PR created from NEXUS IDE."],
    options.workspaceRoot,
    25_000,
  );
  return {
    ok: prRes.ok,
    url: prRes.ok ? prRes.stdout.trim().split(/\s+/).pop() : undefined,
    output: (prRes.stdout || prRes.stderr || "").trim(),
  };
}

function stripDiffPrefix(rawPath: string): string {
  const cleaned = rawPath.trim().replace(/^"(.*)"$/, "$1");
  if (cleaned === "/dev/null") return "/dev/null";
  if (cleaned.startsWith("a/") || cleaned.startsWith("b/")) {
    return cleaned.slice(2);
  }
  return cleaned;
}

/**
 * Parses a git-style or standard unified diff string into structured file & hunk records.
 */
export function parseUnifiedDiff(rawDiff: string): ParsedUnifiedDiffFile[] {
  const text = redactSecrets(rawDiff || "");
  if (!text.trim()) return [];

  const lines = text.split(/\r?\n/);
  const files: ParsedUnifiedDiffFile[] = [];
  let current: ParsedUnifiedDiffFile | null = null;
  let currentRawLines: string[] = [];
  let currentHunk: ParsedDiffHunk | null = null;
  let oldCursor = 0;
  let newCursor = 0;

  const flush = () => {
    if (current) {
      current.rawPatch = currentRawLines.join("\n");
      if (!current.path) {
        current.path = current.newPath !== "/dev/null" ? current.newPath : current.oldPath;
      }
      files.push(current);
    }
    current = null;
    currentRawLines = [];
    currentHunk = null;
  };

  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      flush();
      const match = line.match(/^diff --git\s+a\/(.+?)\s+b\/(.+)$/);
      const oldPath = match ? match[1] : "";
      const newPath = match ? match[2] : "";
      current = {
        path: newPath || oldPath,
        oldPath,
        newPath,
        operation: "modify",
        additions: 0,
        deletions: 0,
        hunks: [],
        rawPatch: "",
      };
      currentRawLines.push(line);
      continue;
    }

    if (line.startsWith("--- ")) {
      const oldP = stripDiffPrefix(line.slice(4));
      if (!current) {
        current = {
          path: oldP === "/dev/null" ? "" : oldP,
          oldPath: oldP,
          newPath: "",
          operation: oldP === "/dev/null" ? "create" : "modify",
          additions: 0,
          deletions: 0,
          hunks: [],
          rawPatch: "",
        };
      } else {
        current.oldPath = oldP;
        if (oldP === "/dev/null") current.operation = "create";
      }
      currentRawLines.push(line);
      continue;
    }

    if (line.startsWith("+++ ")) {
      const newP = stripDiffPrefix(line.slice(4));
      if (current) {
        current.newPath = newP;
        if (newP === "/dev/null") {
          current.operation = "delete";
          current.path = current.oldPath;
        } else {
          current.path = newP;
        }
      }
      currentRawLines.push(line);
      continue;
    }

    if (!current) continue;
    currentRawLines.push(line);

    if (line.startsWith("new file mode ")) {
      current.operation = "create";
      continue;
    }
    if (line.startsWith("deleted file mode ")) {
      current.operation = "delete";
      continue;
    }
    if (line.startsWith("rename from ")) {
      current.operation = "rename";
      current.oldPath = line.slice("rename from ".length).trim();
      continue;
    }
    if (line.startsWith("rename to ")) {
      current.operation = "rename";
      current.newPath = line.slice("rename to ".length).trim();
      current.path = current.newPath;
      continue;
    }

    const hunkMatch = line.match(/^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@(.*)$/);
    if (hunkMatch) {
      const oldStart = Number(hunkMatch[1]);
      const oldCount = hunkMatch[2] !== undefined ? Number(hunkMatch[2]) : 1;
      const newStart = Number(hunkMatch[3]);
      const newCount = hunkMatch[4] !== undefined ? Number(hunkMatch[4]) : 1;
      oldCursor = oldStart;
      newCursor = newStart;
      currentHunk = {
        header: line,
        oldStart,
        oldCount,
        newStart,
        newCount,
        lines: [],
      };
      current.hunks.push(currentHunk);
      continue;
    }

    if (currentHunk) {
      if (line.startsWith("+")) {
        current.additions += 1;
        currentHunk.lines.push({
          type: "add",
          content: line.slice(1),
          newLine: newCursor,
        });
        newCursor += 1;
      } else if (line.startsWith("-")) {
        current.deletions += 1;
        currentHunk.lines.push({
          type: "del",
          content: line.slice(1),
          oldLine: oldCursor,
        });
        oldCursor += 1;
      } else if (line.startsWith(" ") || line === "") {
        currentHunk.lines.push({
          type: "context",
          content: line.startsWith(" ") ? line.slice(1) : "",
          oldLine: oldCursor,
          newLine: newCursor,
        });
        oldCursor += 1;
        newCursor += 1;
      }
    }
  }

  flush();
  return files;
}

export async function getWorkspaceGitDiff(
  workspaceRoot: string,
  options?: { path?: string; staged?: boolean },
): Promise<{ ok: boolean; rawDiff: string; files: ParsedUnifiedDiffFile[] }> {
  const args = ["diff"];
  if (options?.staged) {
    args.push("--cached");
  }
  if (options?.path?.trim()) {
    const safe = resolveSafeWorkspacePath(workspaceRoot, options.path.trim());
    args.push("--", safe.relativePath);
  }
  const res = await runBin("git", args, workspaceRoot, 15_000);
  const rawDiff = redactSecrets(res.stdout || "");
  return {
    ok: res.ok,
    rawDiff,
    files: parseUnifiedDiff(rawDiff),
  };
}

export async function revertWorkingTreeFile(
  workspaceRoot: string,
  filePath: string,
): Promise<{ ok: boolean; path: string; output: string }> {
  const safe = resolveSafeWorkspacePath(workspaceRoot, filePath);
  const prot = isProtectedWorkspacePath(safe.relativePath);
  if (prot.protected) {
    throw new GitPolicyError(prot.reason || `Protected path cannot be reverted: ${safe.relativePath}`);
  }
  const trackedRes = await runBin(
    "git",
    ["ls-files", "--error-unmatch", "--", safe.relativePath],
    workspaceRoot,
  );
  if (trackedRes.ok) {
    const res = await runBin("git", ["checkout", "--", safe.relativePath], workspaceRoot);
    return {
      ok: res.ok,
      path: safe.relativePath,
      output: (res.stdout || res.stderr || `Reverted ${safe.relativePath}`).trim(),
    };
  }
  const cleanRes = await runBin("git", ["clean", "-f", "--", safe.relativePath], workspaceRoot);
  return {
    ok: cleanRes.ok,
    path: safe.relativePath,
    output: (cleanRes.stdout || cleanRes.stderr || `Removed untracked file ${safe.relativePath}`).trim(),
  };
}

export async function applyUnifiedPatch(
  workspaceRoot: string,
  patchText: string,
): Promise<{ ok: boolean; files: string[]; output: string }> {
  const parsed = parseUnifiedDiff(patchText);
  if (parsed.length === 0) {
    throw new GitPolicyError("Patch does not contain any valid unified diff hunks.");
  }
  const touched: string[] = [];
  for (const file of parsed) {
    const target = file.path || file.newPath || file.oldPath;
    if (!target || target === "/dev/null") {
      throw new GitPolicyError("Patch contains an invalid target path.");
    }
    const safe = resolveSafeWorkspacePath(workspaceRoot, target);
    const prot = isProtectedWorkspacePath(safe.relativePath);
    if (prot.protected) {
      throw new GitPolicyError(prot.reason || `Protected path cannot be patched: ${safe.relativePath}`);
    }
    touched.push(safe.relativePath);
  }

  return new Promise((resolvePromise) => {
    const child = spawn("git", ["apply", "--whitespace=nowarn", "-"], {
      cwd: workspaceRoot,
      env: scrubbedGitEnv(),
      shell: false,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d: Buffer) => {
      stdout += d.toString("utf8");
    });
    child.stderr.on("data", (d: Buffer) => {
      stderr += d.toString("utf8");
    });
    child.on("error", (err) => {
      resolvePromise({ ok: false, files: touched, output: redactSecrets(err.message) });
    });
    child.on("close", (code) => {
      resolvePromise({
        ok: code === 0,
        files: touched,
        output: redactSecrets((stdout || stderr || (code === 0 ? "Patch applied." : "git apply failed.")).trim()),
      });
    });
    child.stdin.write(patchText.endsWith("\n") ? patchText : `${patchText}\n`);
    child.stdin.end();
  });
}

async function resolveGitSql(sqlOverride?: SqlClient): Promise<SqlClient> {
  if (sqlOverride) return sqlOverride;
  const { getSql } = await import("@/lib/db");
  return getSql();
}

function atomicWriteForChangeSet(absPath: string, content: string): void {
  mkdirSync(dirname(absPath), { recursive: true });
  const tmpPath = join(dirname(absPath), `.thryvexa-patch-${process.pid}-${createHash("sha1").update(absPath).digest("hex").slice(0, 8)}`);
  writeFileSync(tmpPath, content, "utf8");
  renameSync(tmpPath, absPath);
}

export async function applyChangeSet(
  userId: string,
  projectId: string,
  changeSetId: string,
  workspaceRoot: string,
  sqlOverride?: SqlClient,
): Promise<{ applied: true; changeSetId: string; appliedPaths: string[] }> {
  const sql = await resolveGitSql(sqlOverride);
  await getProjectForUser(userId, projectId, sql);

  const rows = await sql.query<{
    id: string;
    project_id: string;
    diffs: unknown;
    status: string;
  }>("select id, project_id, diffs, status from ide_change_sets where id = $1 and project_id = $2", [
    changeSetId,
    projectId,
  ]);
  const row = rows[0];
  if (!row) {
    throw new GitPolicyError("Change set not found.");
  }
  if (row.status === "rejected") {
    throw new GitPolicyError("Cannot apply a rejected change set.");
  }

  const diffs: ChangeSetFileDiffEntry[] =
    typeof row.diffs === "string"
      ? (JSON.parse(row.diffs) as ChangeSetFileDiffEntry[])
      : Array.isArray(row.diffs)
        ? (row.diffs as ChangeSetFileDiffEntry[])
        : [];

  const appliedPaths: string[] = [];
  for (const d of diffs) {
    const safe = resolveSafeWorkspacePath(workspaceRoot, d.path);
    const prot = isProtectedWorkspacePath(safe.relativePath);
    if (prot.protected) {
      throw new GitPolicyError(prot.reason || `Protected path cannot be modified: ${safe.relativePath}`);
    }
    if (d.op === "rename" && d.previousPath) {
      const prev = resolveSafeWorkspacePath(workspaceRoot, d.previousPath);
      if (isProtectedWorkspacePath(prev.relativePath).protected) {
        throw new GitPolicyError(`Protected path cannot be renamed: ${prev.relativePath}`);
      }
      if (existsSync(prev.absolutePath)) {
        mkdirSync(dirname(safe.absolutePath), { recursive: true });
        renameSync(prev.absolutePath, safe.absolutePath);
      } else if (d.afterContent !== null) {
        atomicWriteForChangeSet(safe.absolutePath, d.afterContent);
      }
      appliedPaths.push(safe.relativePath);
      continue;
    }
    if (d.op === "delete" || d.afterContent === null) {
      if (existsSync(safe.absolutePath)) {
        unlinkSync(safe.absolutePath);
      }
      appliedPaths.push(safe.relativePath);
      continue;
    }
    atomicWriteForChangeSet(safe.absolutePath, d.afterContent);
    appliedPaths.push(safe.relativePath);
  }

  await sql.query("update ide_change_sets set status = 'applied' where id = $1", [changeSetId]);
  return { applied: true, changeSetId, appliedPaths };
}

export async function rejectChangeSet(
  userId: string,
  projectId: string,
  changeSetId: string,
  sqlOverride?: SqlClient,
): Promise<{ rejected: true; changeSetId: string }> {
  const sql = await resolveGitSql(sqlOverride);
  await getProjectForUser(userId, projectId, sql);

  const rows = await sql.query<{ id: string; status: string }>(
    "select id, status from ide_change_sets where id = $1 and project_id = $2",
    [changeSetId, projectId],
  );
  const row = rows[0];
  if (!row) {
    throw new GitPolicyError("Change set not found.");
  }
  if (row.status === "applied") {
    throw new GitPolicyError("Applied change set must be rolled back instead of rejected.");
  }
  await sql.query("update ide_change_sets set status = 'rejected' where id = $1", [changeSetId]);
  return { rejected: true, changeSetId };
}

export function getHeadCommitShaForDeploy(workspaceRoot: string): Promise<string | null> {
  return runBin("git", ["rev-parse", "--short", "HEAD"], workspaceRoot).then((r) =>
    r.ok ? r.stdout.trim() || null : null,
  );
}

export function checkFileExistsInWorkspace(workspaceRoot: string, relPath: string): boolean {
  try {
    const safe = resolveSafeWorkspacePath(workspaceRoot, relPath);
    return existsSync(safe.absolutePath) && readFileSync(safe.absolutePath, "utf8").length >= 0;
  } catch {
    return false;
  }
}
