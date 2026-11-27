import { execFile } from "node:child_process";
import { promisify } from "node:util";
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
