import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  detectBlueprintFromInstruction,
  formatBlueprintPromptBlock,
} from "../agent-runtime/scaffolder-guard.server.ts";
import { getWorkspaceGitStatus } from "../git/git.server.ts";
import {
  listWorkspaceTree,
  readWorkspaceFile,
  searchWorkspaceText,
  type WorkspaceTreeNode,
} from "../file-system/workspace-reader.server.ts";
import type { SqlClient } from "../projects/projects.server.ts";
import { redactSecrets } from "../security/redact.ts";
import { loadWorkspaceAgentsInstructions } from "../skills/agents-md.server.ts";
import { getSkillRegistry } from "../skills/registry.server.ts";
import type { LoopContextSnapshot } from "./types.ts";

async function resolveSql(sqlOverride?: SqlClient): Promise<SqlClient> {
  if (sqlOverride) return sqlOverride;
  const { getSql } = await import("../../lib/db.ts");
  return getSql();
}

function sha256Text(text: Buffer | string): string {
  return createHash("sha256").update(text).digest("hex");
}

export function flattenWorkspaceFiles(nodes: readonly WorkspaceTreeNode[], limit = 350): string[] {
  const out: string[] = [];
  const walk = (items: readonly WorkspaceTreeNode[]) => {
    for (const node of items) {
      if (out.length >= limit) return;
      if (node.kind === "file") {
        out.push(node.path);
      } else if (node.children?.length) {
        walk(node.children);
      }
    }
  };
  walk(nodes);
  return out;
}

export function computeWorkspaceFileHashes(
  workspaceRoot: string,
  paths?: readonly string[],
): { fileHashes: Record<string, string>; rootHash: string } {
  const targetPaths = paths ? [...paths] : flattenWorkspaceFiles(listWorkspaceTree(workspaceRoot, 5).nodes, 300);
  const fileHashes: Record<string, string> = {};
  for (const rel of targetPaths) {
    try {
      const abs = join(workspaceRoot, rel);
      if (!existsSync(abs)) continue;
      const st = statSync(abs);
      if (!st.isFile() || st.size > 512_000) continue;
      fileHashes[rel] = sha256Text(readFileSync(abs));
    } catch {
      /* ignore unreadable */
    }
  }
  const canonical = Object.keys(fileHashes)
    .sort()
    .map((p) => `${p}:${fileHashes[p]}`)
    .join("\n");
  return { fileHashes, rootHash: sha256Text(canonical || "empty") };
}

function detectFrameworkAndStack(workspaceRoot: string): {
  framework: string;
  techStack: string[];
  scripts: Record<string, string>;
} {
  const stack = new Set<string>();
  let framework = "custom";
  let scripts: Record<string, string> = {};
  const pkgPath = join(workspaceRoot, "package.json");
  if (existsSync(pkgPath)) {
    stack.add("Node.js");
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
        scripts?: Record<string, string>;
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      scripts = pkg.scripts ?? {};
      const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
      if (deps["@tanstack/react-start"]) {
        framework = "TanStack Start";
        stack.add("TanStack Start");
      } else if (deps.next) {
        framework = "Next.js";
        stack.add("Next.js");
      } else if (deps.vite) {
        framework = "Vite";
        stack.add("Vite");
      }
      if (deps.react) stack.add("React");
      if (deps.typescript) stack.add("TypeScript");
      if (deps.tailwindcss || deps["@tailwindcss/vite"]) stack.add("Tailwind CSS");
      if (deps.electron) stack.add("Electron");
      if (deps.pg || deps["@electric-sql/pglite"]) stack.add("PostgreSQL");
      if (deps.playwright) stack.add("Playwright");
    } catch {
      /* malformed package.json */
    }
  } else if (existsSync(join(workspaceRoot, "index.html"))) {
    framework = "Static Web (HTML/CSS/JS)";
    stack.add("HTML5");
  }
  return { framework, techStack: [...stack], scripts };
}

function extractKeywords(objective: string): string[] {
  const stop = new Set([
    "build",
    "create",
    "make",
    "fix",
    "update",
    "with",
    "from",
    "that",
    "this",
    "complete",
    "application",
    "feature",
    "please",
    "using",
  ]);
  return objective
    .toLowerCase()
    .split(/[^a-z0-9_-]+/)
    .filter((w) => w.length >= 4 && !stop.has(w))
    .slice(0, 6);
}

export async function buildAndPersistLoopContext(opts: {
  runId: string;
  projectId: string;
  ownerId: string;
  workspaceRoot: string;
  objective: string;
  activeFilePath?: string;
  sqlOverride?: SqlClient;
}): Promise<LoopContextSnapshot> {
  const sql = await resolveSql(opts.sqlOverride);
  const tree = listWorkspaceTree(opts.workspaceRoot, 5);
  const allFiles = flattenWorkspaceFiles(tree.nodes, 300);
  const { fileHashes, rootHash } = computeWorkspaceFileHashes(opts.workspaceRoot, allFiles);
  const { framework, techStack, scripts } = detectFrameworkAndStack(opts.workspaceRoot);

  const git = await getWorkspaceGitStatus(opts.workspaceRoot).catch(() => ({
    ok: false,
    branch: "local",
    headSha: "0000000",
    dirtyFiles: [],
    diffStat: "",
    recentCommits: [],
    ghAuthenticated: false,
    pullRequests: [],
  }));

  const priorityFiles = [
    opts.activeFilePath?.trim(),
    "package.json",
    "tsconfig.json",
    "index.html",
    "src/App.tsx",
    "src/main.tsx",
    "src/index.ts",
    "src/index.js",
  ].filter((x): x is string => Boolean(x));

  const excerpts: string[] = [];
  const included = new Set<string>();

  for (const rel of priorityFiles) {
    if (included.size >= 8 || !allFiles.includes(rel)) continue;
    try {
      const f = readWorkspaceFile(opts.workspaceRoot, rel);
      included.add(f.path);
      excerpts.push(`### ${f.path}\n\`\`\`${f.language}\n${f.content.slice(0, 2200)}\n\`\`\``);
    } catch {
      /* ignore protected/missing */
    }
  }

  for (const kw of extractKeywords(opts.objective)) {
    if (included.size >= 14) break;
    const matches = searchWorkspaceText(opts.workspaceRoot, kw, 8);
    for (const m of matches) {
      if (included.has(m.path) || included.size >= 14) continue;
      try {
        const f = readWorkspaceFile(opts.workspaceRoot, m.path);
        included.add(f.path);
        excerpts.push(`### ${f.path} (matched "${kw}")\n\`\`\`${f.language}\n${f.content.slice(0, 1800)}\n\`\`\``);
      } catch {
        /* ignore */
      }
    }
  }

  if (allFiles.length <= 16) {
    for (const rel of allFiles) {
      if (included.has(rel) || included.size >= 16) break;
      try {
        const f = readWorkspaceFile(opts.workspaceRoot, rel);
        included.add(f.path);
        excerpts.push(`### ${f.path}\n\`\`\`${f.language}\n${f.content.slice(0, 1600)}\n\`\`\``);
      } catch {
        /* ignore */
      }
    }
  }

  const agentsInstructions = loadWorkspaceAgentsInstructions(opts.workspaceRoot);
  const registry = getSkillRegistry({ workspaceRoot: opts.workspaceRoot });
  const enabledSkills = await registry
    .listSkills({ userId: opts.ownerId, enabledOnly: true, sqlOverride: sql })
    .catch(() => []);
  const lowerObjective = opts.objective.toLowerCase();
  const matchedSkills = enabledSkills.filter(
    (s) =>
      s.triggers.some((t) => lowerObjective.includes(t.toLowerCase())) ||
      s.tags.some((t) => lowerObjective.includes(t.toLowerCase())),
  );
  const selectedSkills = (matchedSkills.length > 0 ? matchedSkills : enabledSkills).slice(0, 4);
  const skillsSummaryBlock =
    selectedSkills.length > 0
      ? `Active Skills (${selectedSkills.map((s) => s.slug).join(", ")}):\n${selectedSkills
          .map((s) => `#### ${s.name} (${s.slug} v${s.version})\n${s.instructions.slice(0, 1400)}`)
          .join("\n\n")}`
      : "";
  const blueprint = detectBlueprintFromInstruction(opts.objective);
  const blueprintBlock = blueprint ? formatBlueprintPromptBlock(blueprint) : "";

  const scriptKeys = Object.keys(scripts);
  const summaryMarkdown = redactSecrets(
    [
      `Framework: ${framework} | Stack: ${techStack.join(", ") || "Plaintext/Unknown"}`,
      `Git: branch=${git.branch} (${git.headSha}), dirtyFiles=${git.dirtyFiles.length}`,
      scriptKeys.length ? `Package Scripts: ${scriptKeys.join(", ")}` : "Package Scripts: none detected",
      agentsInstructions.wrappedPromptBlock,
      skillsSummaryBlock,
      blueprintBlock,
      `Workspace Files (${allFiles.length}):\n${allFiles.slice(0, 120).join("\n")}`,
      excerpts.length ? `Relevant Code Excerpts:\n${excerpts.join("\n\n")}` : "Repository currently has no indexed source files yet.",
    ]
      .filter(Boolean)
      .join("\n\n"),
  );

  const id = `ctx_${randomUUID()}`;
  const createdAt = new Date().toISOString();
  await sql.query(
    `insert into ide_loop_contexts
       (id, run_id, project_id, owner_id, workspace_root_hash, framework, git_branch, git_dirty, tech_stack, file_hashes, summary_markdown, stale)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, false)`,
    [
      id,
      opts.runId,
      opts.projectId,
      opts.ownerId,
      rootHash,
      framework,
      git.branch,
      git.dirtyFiles.length > 0,
      JSON.stringify(techStack),
      JSON.stringify(fileHashes),
      summaryMarkdown.slice(0, 24_000),
    ],
  );
  await sql.query(`update ide_agent_runs set context_snapshot_id = $1 where id = $2`, [id, opts.runId]);

  return {
    id,
    runId: opts.runId,
    projectId: opts.projectId,
    ownerId: opts.ownerId,
    workspaceRootHash: rootHash,
    framework,
    gitBranch: git.branch,
    gitDirty: git.dirtyFiles.length > 0,
    techStack,
    fileHashes,
    summaryMarkdown,
    agentsInstructions,
    activeSkillSlugs: selectedSkills.map((s) => s.slug),
    stale: false,
    createdAt,
  };
}

export function detectContextDrift(
  snapshot: Pick<LoopContextSnapshot, "fileHashes" | "workspaceRootHash">,
  workspaceRoot: string,
): { drifted: boolean; changedPaths: string[]; currentHash: string; currentHashes: Record<string, string> } {
  const { fileHashes: currentHashes, rootHash: currentHash } = computeWorkspaceFileHashes(workspaceRoot);
  const changedPaths = new Set<string>();
  for (const [p, oldHash] of Object.entries(snapshot.fileHashes)) {
    if (currentHashes[p] !== oldHash) changedPaths.add(p);
  }
  for (const p of Object.keys(currentHashes)) {
    if (!(p in snapshot.fileHashes)) changedPaths.add(p);
  }
  return {
    drifted: changedPaths.size > 0 || currentHash !== snapshot.workspaceRootHash,
    changedPaths: [...changedPaths],
    currentHash,
    currentHashes,
  };
}

export async function invalidateStaleEvidenceOnDiskChange(opts: {
  runId: string;
  newSnapshotHash: string;
  changedTargets?: string[];
  sqlOverride?: SqlClient;
}): Promise<{ invalidatedVerifications: number; invalidatedApprovals: number }> {
  const sql = await resolveSql(opts.sqlOverride);
  const staleVer = await sql.query<{ id: string }>(
    `update ide_loop_verifications
        set stale = true
      where run_id = $1 and stale = false and input_snapshot_hash <> $2
      returning id`,
    [opts.runId, opts.newSnapshotHash],
  );
  await sql.query(
    `update ide_loop_contexts
        set stale = true
      where run_id = $1 and workspace_root_hash <> $2`,
    [opts.runId, opts.newSnapshotHash],
  );

  let invalidatedApprovals = 0;
  if (opts.changedTargets?.length) {
    for (const target of opts.changedTargets) {
      const staleApp = await sql.query<{ id: string }>(
        `update ide_loop_approvals
            set status = 'stale'
          where run_id = $1 and status in ('pending', 'approved') and target = $2 and artifact_hash <> $3
          returning id`,
        [opts.runId, target, opts.newSnapshotHash],
      );
      invalidatedApprovals += staleApp.length;
    }
  }

  return {
    invalidatedVerifications: staleVer.length,
    invalidatedApprovals,
  };
}
