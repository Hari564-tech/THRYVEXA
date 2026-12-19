import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { z } from "zod";
import { isCriticalConfigPath } from "../agent-runtime/workspace-agent.server.ts";
import { findSpecializedAgent } from "../agents/catalog.ts";
import type { AgentToolPermission, SpecializedAgentId } from "../agents/types.ts";
import {
  listWorkspaceTree,
  readWorkspaceFile,
  searchWorkspaceText,
} from "../file-system/workspace-reader.server.ts";
import {
  deleteWorkspaceFileMutation,
  patchWorkspaceFileMutation,
  writeWorkspaceFileMutation,
} from "../file-system/workspace-writer.server.ts";
import { createLocalGitCommit, getWorkspaceGitStatus, pushBranchWithApproval } from "../git/git.server.ts";
import {
  discoverAgentMcpTools,
  executeMcpTargetTool,
  McpApprovalRequiredError,
} from "../integrations/mcp-client.server.ts";
import { getMcpServerWithSecrets } from "../integrations/mcp-store.server.ts";
import {
  executePluginTool,
  listPluginAgentTools,
  resolvePluginToolByQualifiedName,
} from "../plugins/registry.server.ts";
import type { SqlClient } from "../projects/projects.server.ts";
import {
  computeApprovalArtifactHash,
  createApprovalRequest,
  requireApprovedArtifact,
} from "../security/approvals.server.ts";
import { classifyCommand } from "../security/command-policy.ts";
import { isProtectedWorkspacePath, resolveSafeWorkspacePath } from "../security/path-guard.ts";
import { redactSecrets } from "../security/redact.ts";
import { runRestrictedCommand } from "../terminal/runner.server.ts";
import { computeWorkspaceFileHashes, flattenWorkspaceFiles, invalidateStaleEvidenceOnDiskChange } from "./context-engine.server.ts";
import type { AuthorityLevel, LoopObservationRecord } from "./types.ts";

export class AciPermissionError extends Error {
  readonly authorityRequired: AuthorityLevel;
  constructor(message: string, authorityRequired: AuthorityLevel) {
    super(message);
    this.name = "AciPermissionError";
    this.authorityRequired = authorityRequired;
  }
}

export class AciApprovalRequiredError extends Error {
  readonly authorityLevel: AuthorityLevel;
  readonly target: string;
  readonly artifactHash: string;
  readonly actionType: string;
  readonly approvalId?: string;

  constructor(opts: {
    message: string;
    authorityLevel: AuthorityLevel;
    target: string;
    artifactHash: string;
    actionType: string;
    approvalId?: string;
  }) {
    super(opts.message);
    this.name = "AciApprovalRequiredError";
    this.authorityLevel = opts.authorityLevel;
    this.target = opts.target;
    this.artifactHash = opts.artifactHash;
    this.actionType = opts.actionType;
    this.approvalId = opts.approvalId;
  }
}

export const AciToolNameSchema = z.enum([
  "list_directory",
  "search_files",
  "search_text",
  "inspect_file",
  "inspect_dependencies",
  "inspect_git_status",
  "create_file",
  "apply_patch",
  "replace_range",
  "delete_file",
  "run_allowed_command",
  "run_tests",
  "run_typecheck",
  "run_linter",
  "run_build",
  "verify_file_exists",
  "verify_file_hash",
  "commit_changes",
  "push_changes",
]);

export type AciToolName = z.infer<typeof AciToolNameSchema>;

export interface AciToolSpec {
  name: AciToolName;
  category: "repository" | "editing" | "execution" | "git" | "verification";
  authorityLevel: AuthorityLevel;
  requiredPermission: AgentToolPermission;
  description: string;
}

export const ACI_TOOL_CATALOG: Record<AciToolName, AciToolSpec> = {
  list_directory: {
    name: "list_directory",
    category: "repository",
    authorityLevel: 1,
    requiredPermission: "workspace_read",
    description: "List workspace directory tree respecting ignore rules.",
  },
  search_files: {
    name: "search_files",
    category: "repository",
    authorityLevel: 1,
    requiredPermission: "workspace_search",
    description: "Find file paths matching a substring or filename filter.",
  },
  search_text: {
    name: "search_text",
    category: "repository",
    authorityLevel: 1,
    requiredPermission: "workspace_search",
    description: "Search source file contents within the active workspace.",
  },
  inspect_file: {
    name: "inspect_file",
    category: "repository",
    authorityLevel: 1,
    requiredPermission: "workspace_read",
    description: "Read file content and compute its current SHA-256 hash.",
  },
  inspect_dependencies: {
    name: "inspect_dependencies",
    category: "repository",
    authorityLevel: 1,
    requiredPermission: "workspace_read",
    description: "Inspect package.json scripts and installed dependency declarations.",
  },
  inspect_git_status: {
    name: "inspect_git_status",
    category: "git",
    authorityLevel: 1,
    requiredPermission: "git_read",
    description: "Read current Git branch, HEAD commit SHA, and dirty workspace files.",
  },
  create_file: {
    name: "create_file",
    category: "editing",
    authorityLevel: 2,
    requiredPermission: "workspace_write",
    description: "Create or overwrite a non-protected file atomically with ChangeSet tracking.",
  },
  apply_patch: {
    name: "apply_patch",
    category: "editing",
    authorityLevel: 2,
    requiredPermission: "workspace_write",
    description: "Apply a surgical search/replace patch to an existing file with optimistic concurrency.",
  },
  replace_range: {
    name: "replace_range",
    category: "editing",
    authorityLevel: 2,
    requiredPermission: "workspace_write",
    description: "Replace 1-based inclusive line range inside an existing workspace file.",
  },
  delete_file: {
    name: "delete_file",
    category: "editing",
    authorityLevel: 5,
    requiredPermission: "workspace_write",
    description: "Delete a workspace file (Level 5 destructive operation requiring explicit approval).",
  },
  run_allowed_command: {
    name: "run_allowed_command",
    category: "execution",
    authorityLevel: 3,
    requiredPermission: "terminal_build_test",
    description: "Run an allowlisted command inside the workspace with secret scrubbing.",
  },
  run_tests: {
    name: "run_tests",
    category: "verification",
    authorityLevel: 3,
    requiredPermission: "terminal_build_test",
    description: "Run repository test script or provided allowlisted test command.",
  },
  run_typecheck: {
    name: "run_typecheck",
    category: "verification",
    authorityLevel: 3,
    requiredPermission: "terminal_build_test",
    description: "Run TypeScript compiler type checking inside the workspace.",
  },
  run_linter: {
    name: "run_linter",
    category: "verification",
    authorityLevel: 3,
    requiredPermission: "terminal_build_test",
    description: "Run repository lint check inside the workspace.",
  },
  run_build: {
    name: "run_build",
    category: "verification",
    authorityLevel: 3,
    requiredPermission: "terminal_build_test",
    description: "Run repository build script inside the workspace.",
  },
  verify_file_exists: {
    name: "verify_file_exists",
    category: "verification",
    authorityLevel: 1,
    requiredPermission: "workspace_read",
    description: "Independently verify that a file exists on disk with size and SHA-256 digest.",
  },
  verify_file_hash: {
    name: "verify_file_hash",
    category: "verification",
    authorityLevel: 1,
    requiredPermission: "workspace_read",
    description: "Verify exact SHA-256 content hash of a workspace file.",
  },
  commit_changes: {
    name: "commit_changes",
    category: "git",
    authorityLevel: 3,
    requiredPermission: "git_commit",
    description: "Create a local Git commit for non-protected workspace changes.",
  },
  push_changes: {
    name: "push_changes",
    category: "git",
    authorityLevel: 5,
    requiredPermission: "git_push_approval",
    description: "Push commits to Git remote origin (Level 5 action requiring explicit approval).",
  },
};

async function resolveSql(sqlOverride?: SqlClient): Promise<SqlClient> {
  if (sqlOverride) return sqlOverride;
  const { getSql } = await import("../../lib/db.ts");
  return getSql();
}

export interface LoopAvailableTool {
  name: string;
  kind: "aci" | "mcp" | "plugin";
  authorityLevel: AuthorityLevel;
  description: string;
}

export async function listAvailableLoopTools(opts: {
  userId: string;
  mcpServerIds?: string[];
  maxAuthorityLevel?: AuthorityLevel;
  sqlOverride?: SqlClient;
  fetchImpl?: typeof fetch;
}): Promise<LoopAvailableTool[]> {
  const maxAuth = opts.maxAuthorityLevel ?? 3;
  const out: LoopAvailableTool[] = Object.values(ACI_TOOL_CATALOG)
    .filter((spec) => spec.authorityLevel <= maxAuth)
    .map((spec) => ({
      name: spec.name,
      kind: "aci",
      authorityLevel: spec.authorityLevel,
      description: spec.description,
    }));

  const mcpTools = await discoverAgentMcpTools(opts.userId, {
    serverIds: opts.mcpServerIds?.length ? opts.mcpServerIds : undefined,
    sql: opts.sqlOverride,
    fetchImpl: opts.fetchImpl,
  }).catch(() => []);
  for (const mt of mcpTools) {
    const auth: AuthorityLevel =
      mt.approvalPolicy === "always" || (mt.approvalPolicy === "mutating" && mt.isMutating) ? 4 : 1;
    out.push({
      name: mt.qualifiedName,
      kind: "mcp",
      authorityLevel: auth,
      description: `MCP (${mt.serverName}): ${mt.description}`,
    });
  }

  for (const pt of listPluginAgentTools()) {
    out.push({
      name: pt.agentToolName,
      kind: "plugin",
      authorityLevel: pt.authorityLevel,
      description: `Plugin (${pt.pluginId}): ${pt.description}`,
    });
  }

  return out;
}

function fileHashOrZero(workspaceRoot: string, relPath?: string): string {
  if (!relPath) return "no-target";
  try {
    const safe = resolveSafeWorkspacePath(workspaceRoot, relPath);
    if (!existsSync(safe.absolutePath)) return "missing";
    return createHash("sha256").update(readFileSync(safe.absolutePath)).digest("hex");
  } catch {
    return "unreadable";
  }
}

export async function recordLoopObservation(
  obs: Omit<LoopObservationRecord, "id" | "createdAt">,
  sqlOverride?: SqlClient,
): Promise<LoopObservationRecord> {
  const sql = await resolveSql(sqlOverride);
  const rows = await sql.query<{
    id: number;
    run_id: string;
    task_id: string | null;
    project_id: string;
    agent_id: string;
    tool_name: string;
    authority_level: number;
    input_summary: string;
    output_summary: string;
    ok: boolean;
    exit_code: number | null;
    file_hashes_after: unknown;
    duration_ms: number;
    created_at: unknown;
  }>(
    `insert into ide_loop_observations
       (run_id, task_id, project_id, agent_id, tool_name, authority_level, input_summary, output_summary, ok, exit_code, file_hashes_after, duration_ms)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
     returning *`,
    [
      obs.runId,
      obs.taskId,
      obs.projectId,
      obs.agentId,
      obs.toolName,
      obs.authorityLevel,
      redactSecrets(obs.inputSummary).slice(0, 600),
      redactSecrets(obs.outputSummary).slice(0, 2000),
      obs.ok,
      obs.exitCode,
      JSON.stringify(obs.fileHashesAfter ?? {}),
      Math.max(0, Math.round(obs.durationMs)),
    ],
  );
  const r = rows[0];
  return {
    id: Number(r.id),
    runId: r.run_id,
    taskId: r.task_id,
    projectId: r.project_id,
    agentId: r.agent_id,
    toolName: r.tool_name,
    authorityLevel: Number(r.authority_level) as AuthorityLevel,
    inputSummary: r.input_summary,
    outputSummary: r.output_summary,
    ok: Boolean(r.ok),
    exitCode: r.exit_code === null ? null : Number(r.exit_code),
    fileHashesAfter:
      typeof r.file_hashes_after === "object" && r.file_hashes_after
        ? (r.file_hashes_after as Record<string, string>)
        : {},
    durationMs: Number(r.duration_ms),
    createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
  };
}

export async function executeAciTool(opts: {
  runId: string;
  taskId?: string | null;
  projectId: string;
  userId: string;
  agentId: SpecializedAgentId;
  workspaceRoot: string;
  toolName: AciToolName | string;
  args: Record<string, unknown>;
  maxAuthorityLevel?: AuthorityLevel;
  approvedActions?: ReadonlyMap<string, string>; // key -> approved artifactHash
  approvalId?: string | null;
  mcpServerIds?: string[];
  sqlOverride?: SqlClient;
  fetchImpl?: typeof fetch;
}): Promise<{
  ok: boolean;
  data: Record<string, unknown>;
  summary: string;
  changedPath?: string;
  changeOp?: "create" | "edit" | "write" | "delete";
  observation: LoopObservationRecord;
}> {
  const isMcpTool = opts.toolName.startsWith("mcp__");
  const isPluginTool = opts.toolName.startsWith("plugin__");
  const spec = !isMcpTool && !isPluginTool ? ACI_TOOL_CATALOG[opts.toolName as AciToolName] : undefined;
  if (!isMcpTool && !isPluginTool && !spec) {
    throw new Error(`Unknown ACI tool: ${String(opts.toolName)}`);
  }

  const agent = findSpecializedAgent(opts.agentId);
  const maxAuth = opts.maxAuthorityLevel ?? 3;
  const rawPath = typeof opts.args.path === "string" ? opts.args.path.trim() : "";

  if (isMcpTool) {
    if (opts.agentId !== "supervisor" && !agent.toolPermissions.includes("mcp_scoped_call")) {
      throw new AciPermissionError(
        `Agent @${opts.agentId} lacks required permission "mcp_scoped_call" for MCP tool "${opts.toolName}".`,
        4,
      );
    }
    const discovered = await discoverAgentMcpTools(opts.userId, {
      serverIds: opts.mcpServerIds?.length ? opts.mcpServerIds : undefined,
      sql: opts.sqlOverride,
      fetchImpl: opts.fetchImpl,
    });
    const mcpSpec = discovered.find((t) => t.qualifiedName === opts.toolName);
    if (!mcpSpec) {
      throw new Error(`MCP tool "${opts.toolName}" is not bound or enabled.`);
    }
    const mcpAuth: AuthorityLevel =
      mcpSpec.approvalPolicy === "always" || (mcpSpec.approvalPolicy === "mutating" && mcpSpec.isMutating) ? 4 : 1;
    const artifactHash = computeApprovalArtifactHash({
      serverId: mcpSpec.serverId,
      toolName: mcpSpec.toolName,
      args: opts.args,
    });
    const approvalKey = `${opts.toolName}:${mcpSpec.serverId}`;
    const preApproved =
      Boolean(opts.approvedActions?.get(approvalKey) === artifactHash) ||
      Boolean(opts.approvedActions?.get(opts.toolName) === artifactHash);

    if (mcpAuth > maxAuth && !preApproved && !opts.approvalId) {
      const approval = await createApprovalRequest(
        {
          userId: opts.userId,
          projectId: opts.projectId,
          source: "mcp",
          runId: opts.runId,
          actionType: "mcp_tool_call",
          authorityLevel: mcpAuth,
          target: opts.toolName,
          payloadPreview: redactSecrets(JSON.stringify(opts.args, null, 2)),
          artifactHash,
        },
        opts.sqlOverride,
      );
      throw new AciApprovalRequiredError({
        message: `Authority Level ${mcpAuth} (${opts.toolName}) requires explicit human approval.`,
        authorityLevel: mcpAuth,
        target: opts.toolName,
        artifactHash,
        actionType: opts.toolName,
        approvalId: approval.id,
      });
    }

    const startedAt = Date.now();
    try {
      const resolvedServer = await getMcpServerWithSecrets(mcpSpec.serverId, opts.userId, opts.sqlOverride);
      const mcpRes = await executeMcpTargetTool({
        target: resolvedServer.target,
        toolName: mcpSpec.toolName,
        args: opts.args,
        userId: opts.userId,
        projectId: opts.projectId,
        runId: opts.runId,
        approvalId: opts.approvalId,
        approved: preApproved,
        sql: opts.sqlOverride,
        fetchImpl: opts.fetchImpl,
      });
      const summary = mcpRes.ok
        ? `MCP ${mcpSpec.serverName}/${mcpSpec.toolName} succeeded.`
        : mcpRes.error || `MCP ${mcpSpec.toolName} failed.`;
      const observation = await recordLoopObservation(
        {
          runId: opts.runId,
          taskId: opts.taskId ?? null,
          projectId: opts.projectId,
          agentId: opts.agentId,
          toolName: opts.toolName,
          authorityLevel: mcpAuth,
          inputSummary: JSON.stringify(opts.args),
          outputSummary: summary,
          ok: mcpRes.ok,
          exitCode: mcpRes.ok ? 0 : 1,
          fileHashesAfter: {},
          durationMs: Date.now() - startedAt,
        },
        opts.sqlOverride,
      );
      return {
        ok: mcpRes.ok,
        data: { output: mcpRes.output, logs: mcpRes.logs ?? [], error: mcpRes.error },
        summary,
        observation,
      };
    } catch (err) {
      if (err instanceof McpApprovalRequiredError) {
        const reqErr = new AciApprovalRequiredError({
          message: err.message,
          authorityLevel: mcpAuth,
          target: opts.toolName,
          artifactHash: err.artifactHash ?? artifactHash,
          actionType: opts.toolName,
          approvalId: err.approvalId,
        });
        await recordLoopObservation(
          {
            runId: opts.runId,
            taskId: opts.taskId ?? null,
            projectId: opts.projectId,
            agentId: opts.agentId,
            toolName: opts.toolName,
            authorityLevel: mcpAuth,
            inputSummary: JSON.stringify(opts.args),
            outputSummary: reqErr.message,
            ok: false,
            exitCode: 403,
            fileHashesAfter: {},
            durationMs: Date.now() - startedAt,
          },
          opts.sqlOverride,
        );
        throw reqErr;
      }
      throw err;
    }
  }

  if (isPluginTool) {
    const resolvedPlugin = resolvePluginToolByQualifiedName(opts.toolName);
    if (!resolvedPlugin) {
      throw new Error(`Plugin tool "${opts.toolName}" was not found.`);
    }
    const pluginAuth = resolvedPlugin.tool.authorityLevel;
    const artifactHash = computeApprovalArtifactHash({
      pluginId: resolvedPlugin.adapter.id,
      toolName: resolvedPlugin.tool.name,
      args: opts.args,
    });
    if (
      (pluginAuth > maxAuth || resolvedPlugin.tool.requiresApproval) &&
      !opts.approvalId &&
      opts.approvedActions?.get(`${opts.toolName}:${resolvedPlugin.adapter.id}`) !== artifactHash &&
      opts.approvedActions?.get(opts.toolName) !== artifactHash
    ) {
      const approval = await createApprovalRequest(
        {
          userId: opts.userId,
          projectId: opts.projectId,
          source: "plugin",
          runId: opts.runId,
          actionType: resolvedPlugin.tool.qualifiedName,
          authorityLevel: pluginAuth,
          target: resolvedPlugin.tool.qualifiedName,
          payloadPreview: redactSecrets(JSON.stringify(opts.args, null, 2)),
          artifactHash,
        },
        opts.sqlOverride,
      );
      const reqErr = new AciApprovalRequiredError({
        message: `Plugin tool "${resolvedPlugin.tool.qualifiedName}" requires explicit human approval.`,
        authorityLevel: pluginAuth,
        target: resolvedPlugin.tool.qualifiedName,
        artifactHash,
        actionType: resolvedPlugin.tool.qualifiedName,
        approvalId: approval.id,
      });
      await recordLoopObservation(
        {
          runId: opts.runId,
          taskId: opts.taskId ?? null,
          projectId: opts.projectId,
          agentId: opts.agentId,
          toolName: opts.toolName,
          authorityLevel: pluginAuth,
          inputSummary: JSON.stringify(opts.args),
          outputSummary: reqErr.message,
          ok: false,
          exitCode: 403,
          fileHashesAfter: {},
          durationMs: 0,
        },
        opts.sqlOverride,
      );
      throw reqErr;
    }

    const startedAt = Date.now();
    const pluginRes = await executePluginTool({
      pluginId: resolvedPlugin.adapter.id,
      toolName: resolvedPlugin.tool.name,
      userId: opts.userId,
      args: opts.args,
      projectId: opts.projectId,
      runId: opts.runId,
      approvalId: opts.approvalId,
      sql: opts.sqlOverride,
      fetchImpl: opts.fetchImpl,
    });
    if (pluginRes.requiresApproval) {
      throw new AciApprovalRequiredError({
        message: pluginRes.summary,
        authorityLevel: pluginAuth,
        target: resolvedPlugin.tool.qualifiedName,
        artifactHash: pluginRes.artifactHash ?? artifactHash,
        actionType: resolvedPlugin.tool.qualifiedName,
        approvalId: pluginRes.approvalId,
      });
    }
    const observation = await recordLoopObservation(
      {
        runId: opts.runId,
        taskId: opts.taskId ?? null,
        projectId: opts.projectId,
        agentId: opts.agentId,
        toolName: opts.toolName,
        authorityLevel: pluginAuth,
        inputSummary: JSON.stringify(opts.args),
        outputSummary: pluginRes.summary,
        ok: pluginRes.ok,
        exitCode: pluginRes.ok ? 0 : 1,
        fileHashesAfter: {},
        durationMs: Date.now() - startedAt,
      },
      opts.sqlOverride,
    );
    return {
      ok: pluginRes.ok,
      data: { data: pluginRes.data, logs: pluginRes.logs, error: pluginRes.error },
      summary: pluginRes.summary,
      observation,
    };
  }

  // Standard ACI tool branch
  if (
    opts.agentId !== "supervisor" &&
    !agent.toolPermissions.includes(spec!.requiredPermission) &&
    !(opts.agentId === "debugger" && spec!.requiredPermission === "workspace_write")
  ) {
    throw new AciPermissionError(
      `Agent @${opts.agentId} lacks required permission "${spec!.requiredPermission}" for tool "${spec!.name}".`,
      spec!.authorityLevel,
    );
  }

  const isProtected = rawPath ? isProtectedWorkspacePath(rawPath).protected : false;
  let existingCriticalOverwrite = false;
  if (
    rawPath &&
    (spec!.name === "create_file" || spec!.name === "apply_patch" || spec!.name === "replace_range") &&
    isCriticalConfigPath(rawPath)
  ) {
    try {
      const safe = resolveSafeWorkspacePath(opts.workspaceRoot, rawPath);
      existingCriticalOverwrite = existsSync(safe.absolutePath);
    } catch {
      existingCriticalOverwrite = false;
    }
  }
  const cmdRequiresApproval =
    spec!.name === "run_allowed_command" &&
    typeof opts.args.command === "string" &&
    classifyCommand(opts.args.command).tier === "approval_required";

  const effectiveAuthority: AuthorityLevel =
    isProtected || spec!.name === "delete_file"
      ? 5
      : existingCriticalOverwrite || cmdRequiresApproval
        ? 4
        : spec!.authorityLevel;

  if (effectiveAuthority > maxAuth) {
    const approvalKey = `${spec!.name}:${rawPath || "*"}`;
    const currentHash = fileHashOrZero(opts.workspaceRoot, rawPath || undefined);
    const approvedHash = opts.approvedActions?.get(approvalKey) ?? opts.approvedActions?.get(spec!.name);
    let verifiedViaUnifiedApproval = false;
    if (opts.approvalId?.trim()) {
      await requireApprovedArtifact(
        {
          approvalId: opts.approvalId.trim(),
          userId: opts.userId,
          artifactHash: currentHash,
          source: "loop_engine",
        },
        opts.sqlOverride,
      );
      verifiedViaUnifiedApproval = true;
    }
    if (!verifiedViaUnifiedApproval && (!approvedHash || approvedHash !== currentHash)) {
      throw new AciApprovalRequiredError({
        message: `Authority Level ${effectiveAuthority} (${spec!.name}${rawPath ? ` on ${rawPath}` : ""}) requires explicit human approval.`,
        authorityLevel: effectiveAuthority,
        target: rawPath || spec!.name,
        artifactHash: currentHash,
        actionType: spec!.name,
      });
    }
  }

  const startedAt = Date.now();
  let ok = true;
  let exitCode: number | null = 0;
  let summary = "";
  let data: Record<string, unknown> = {};
  let changedPath: string | undefined;
  let changeOp: "create" | "edit" | "write" | "delete" | undefined;
  const hashesAfter: Record<string, string> = {};

  try {
    switch (opts.toolName as AciToolName) {
      case "list_directory": {
        const depth = Math.min(8, Math.max(1, Number(opts.args.maxDepth ?? 4) || 4));
        const tree = listWorkspaceTree(opts.workspaceRoot, depth);
        const files = flattenWorkspaceFiles(tree.nodes, 300);
        data = { files };
        summary = `Listed ${files.length} workspace file(s).`;
        break;
      }
      case "search_files": {
        const q = String(opts.args.query ?? opts.args.globOrSubstr ?? "").toLowerCase();
        const files = flattenWorkspaceFiles(listWorkspaceTree(opts.workspaceRoot, 6).nodes, 500).filter((f) =>
          q ? f.toLowerCase().includes(q) : true,
        );
        data = { files: files.slice(0, 80) };
        summary = `Matched ${data.files ? (data.files as string[]).length : 0} file path(s).`;
        break;
      }
      case "search_text": {
        const q = String(opts.args.query ?? "").trim();
        const matches = q ? searchWorkspaceText(opts.workspaceRoot, q, 25) : [];
        data = { matches };
        summary = `Text search "${q}" returned ${matches.length} hit(s).`;
        break;
      }
      case "inspect_file": {
        const f = readWorkspaceFile(opts.workspaceRoot, rawPath);
        const lines = f.content.split(/\r?\n/);
        const startLine = Math.max(1, Number(opts.args.startLine ?? 1) || 1);
        const endLine = Math.min(lines.length, Number(opts.args.endLine ?? startLine + 240) || lines.length);
        const excerpt = lines.slice(startLine - 1, endLine).join("\n");
        data = { path: f.path, sha256: f.sha256, totalLines: lines.length, startLine, endLine, content: excerpt };
        hashesAfter[f.path] = f.sha256;
        summary = `Inspected ${f.path} (${lines.length} lines, sha256:${f.sha256.slice(0, 10)}).`;
        break;
      }
      case "inspect_dependencies": {
        const pkgPath = resolveSafeWorkspacePath(opts.workspaceRoot, "package.json");
        if (!existsSync(pkgPath.absolutePath)) {
          data = { exists: false };
          summary = "No package.json present in workspace.";
        } else {
          const parsed = JSON.parse(readFileSync(pkgPath.absolutePath, "utf8")) as Record<string, unknown>;
          data = {
            exists: true,
            name: parsed.name ?? null,
            scripts: parsed.scripts ?? {},
            dependencies: parsed.dependencies ?? {},
            devDependencies: parsed.devDependencies ?? {},
          };
          summary = `Inspected package.json scripts (${Object.keys((parsed.scripts as object) || {}).join(", ") || "none"}).`;
        }
        break;
      }
      case "inspect_git_status": {
        const git = await getWorkspaceGitStatus(opts.workspaceRoot);
        data = { ...git };
        summary = `Git ${git.branch} (${git.headSha}), ${git.dirtyFiles.length} dirty file(s).`;
        break;
      }
      case "create_file": {
        const content = String(opts.args.content ?? "");
        const res = await writeWorkspaceFileMutation({
          userId: opts.userId,
          projectId: opts.projectId,
          workspaceRoot: opts.workspaceRoot,
          path: rawPath,
          content,
          agentId: opts.agentId,
          runId: opts.runId,
          taskId: opts.taskId ?? null,
          sqlOverride: opts.sqlOverride,
        });
        changedPath = res.file.path;
        changeOp = "create";
        hashesAfter[res.file.path] = res.file.sha256;
        const { rootHash } = computeWorkspaceFileHashes(opts.workspaceRoot);
        await invalidateStaleEvidenceOnDiskChange({
          runId: opts.runId,
          newSnapshotHash: rootHash,
          changedTargets: [res.file.path],
          sqlOverride: opts.sqlOverride,
        });
        data = { path: res.file.path, sha256: res.file.sha256, changeSetId: res.changeSet.id };
        summary = `Created/wrote ${res.file.path} (sha256:${res.file.sha256.slice(0, 10)}).`;
        break;
      }
      case "apply_patch": {
        const search = String(opts.args.search ?? "");
        const replace = String(opts.args.replace ?? "");
        const res = await patchWorkspaceFileMutation({
          userId: opts.userId,
          projectId: opts.projectId,
          workspaceRoot: opts.workspaceRoot,
          path: rawPath,
          search,
          replace,
          agentId: opts.agentId,
          sqlOverride: opts.sqlOverride,
        });
        changedPath = res.file.path;
        changeOp = "edit";
        hashesAfter[res.file.path] = res.file.sha256;
        const { rootHash } = computeWorkspaceFileHashes(opts.workspaceRoot);
        await invalidateStaleEvidenceOnDiskChange({
          runId: opts.runId,
          newSnapshotHash: rootHash,
          changedTargets: [res.file.path],
          sqlOverride: opts.sqlOverride,
        });
        data = { path: res.file.path, sha256: res.file.sha256, changeSetId: res.changeSet.id };
        summary = `Patched ${res.file.path} cleanly (sha256:${res.file.sha256.slice(0, 10)}).`;
        break;
      }
      case "replace_range": {
        const f = readWorkspaceFile(opts.workspaceRoot, rawPath);
        const lines = f.content.split(/\r?\n/);
        const start = Math.max(1, Number(opts.args.startLine ?? 1) || 1);
        const end = Math.min(lines.length, Number(opts.args.endLine ?? start) || start);
        const replacement = String(opts.args.replacement ?? "");
        const nextContent = [...lines.slice(0, start - 1), replacement, ...lines.slice(end)].join("\n");
        const res = await writeWorkspaceFileMutation({
          userId: opts.userId,
          projectId: opts.projectId,
          workspaceRoot: opts.workspaceRoot,
          path: rawPath,
          content: nextContent,
          expectedSha256: f.sha256,
          agentId: opts.agentId,
          runId: opts.runId,
          taskId: opts.taskId ?? null,
          sqlOverride: opts.sqlOverride,
        });
        changedPath = res.file.path;
        changeOp = "edit";
        hashesAfter[res.file.path] = res.file.sha256;
        data = { path: res.file.path, sha256: res.file.sha256, changeSetId: res.changeSet.id };
        summary = `Replaced lines ${start}-${end} in ${res.file.path}.`;
        break;
      }
      case "delete_file": {
        const res = await deleteWorkspaceFileMutation({
          userId: opts.userId,
          projectId: opts.projectId,
          workspaceRoot: opts.workspaceRoot,
          path: rawPath,
          agentId: opts.agentId,
          sqlOverride: opts.sqlOverride,
        });
        changedPath = res.path;
        changeOp = "delete";
        data = { deletedPath: res.path, changeSetId: res.changeSet.id };
        summary = `Deleted ${res.path}.`;
        break;
      }
      case "run_allowed_command":
      case "run_tests":
      case "run_typecheck":
      case "run_linter":
      case "run_build": {
        const defaultCmd =
          opts.toolName === "run_tests"
            ? "npm test"
            : opts.toolName === "run_typecheck"
              ? "npm run typecheck"
              : opts.toolName === "run_linter"
                ? "npm run lint"
                : opts.toolName === "run_build"
                  ? "npm run build"
                  : String(opts.args.command ?? "").trim();
        const cmd = String(opts.args.command ?? "").trim() || defaultCmd;
        const cmdRes = await runRestrictedCommand({
          workspaceRoot: opts.workspaceRoot,
          command: cmd,
          approved: Boolean(opts.args.approved),
          timeoutMs: 45_000,
        });
        ok = cmdRes.ok;
        exitCode = cmdRes.exitCode;
        data = {
          command: cmd,
          exitCode: cmdRes.exitCode,
          stdout: cmdRes.stdout,
          stderr: cmdRes.stderr,
          diagnostics: cmdRes.diagnostics,
          durationMs: cmdRes.durationMs,
        };
        summary = `${cmd} -> ${cmdRes.ok ? "PASS" : `FAIL (exit ${cmdRes.exitCode})`} (${cmdRes.durationMs}ms)`;
        break;
      }
      case "verify_file_exists": {
        const safe = resolveSafeWorkspacePath(opts.workspaceRoot, rawPath);
        const exists = existsSync(safe.absolutePath) && statSync(safe.absolutePath).isFile();
        const sha = exists ? fileHashOrZero(opts.workspaceRoot, rawPath) : null;
        const sizeBytes = exists ? statSync(safe.absolutePath).size : 0;
        ok = exists;
        if (sha) hashesAfter[safe.relativePath] = sha;
        data = { exists, path: safe.relativePath, sha256: sha, sizeBytes };
        summary = exists ? `Verified ${safe.relativePath} exists (${sizeBytes} bytes).` : `Missing expected file ${safe.relativePath}.`;
        break;
      }
      case "verify_file_hash": {
        const safe = resolveSafeWorkspacePath(opts.workspaceRoot, rawPath);
        const actualSha256 = fileHashOrZero(opts.workspaceRoot, rawPath);
        const expectedSha256 = String(opts.args.expectedSha256 ?? "");
        const matches = actualSha256 === expectedSha256;
        ok = matches;
        data = { path: safe.relativePath, matches, actualSha256, expectedSha256 };
        summary = matches ? `Hash verified for ${safe.relativePath}.` : `Hash mismatch for ${safe.relativePath}.`;
        break;
      }
      case "commit_changes": {
        const msg = String(opts.args.message ?? "Apply verified THRYVEXA Loop Engine changes").trim();
        const commitRes = await createLocalGitCommit({ workspaceRoot: opts.workspaceRoot, message: msg });
        ok = commitRes.ok;
        data = { ...commitRes };
        summary = commitRes.output;
        break;
      }
      case "push_changes": {
        const pushRes = await pushBranchWithApproval({
          workspaceRoot: opts.workspaceRoot,
          approved: Boolean(opts.args.approved),
        });
        ok = pushRes.ok;
        data = { ...pushRes };
        summary = pushRes.output || `Pushed branch ${pushRes.branch}.`;
        break;
      }
    }
  } catch (err) {
    if (err instanceof AciApprovalRequiredError || err instanceof AciPermissionError) {
      await recordLoopObservation(
        {
          runId: opts.runId,
          taskId: opts.taskId ?? null,
          projectId: opts.projectId,
          agentId: opts.agentId,
          toolName: spec!.name,
          authorityLevel: effectiveAuthority,
          inputSummary: JSON.stringify(opts.args),
          outputSummary: err.message,
          ok: false,
          exitCode: 403,
          fileHashesAfter: {},
          durationMs: Date.now() - startedAt,
        },
        opts.sqlOverride,
      );
      throw err;
    }
    ok = false;
    exitCode = 1;
    summary = redactSecrets(err instanceof Error ? err.message : String(err));
    data = { error: summary };
  }

  const observation = await recordLoopObservation(
    {
      runId: opts.runId,
      taskId: opts.taskId ?? null,
      projectId: opts.projectId,
      agentId: opts.agentId,
      toolName: spec!.name,
      authorityLevel: effectiveAuthority,
      inputSummary: JSON.stringify(opts.args),
      outputSummary: summary,
      ok,
      exitCode,
      fileHashesAfter: hashesAfter,
      durationMs: Date.now() - startedAt,
    },
    opts.sqlOverride,
  );

  return { ok, data, summary, changedPath, changeOp, observation };
}
