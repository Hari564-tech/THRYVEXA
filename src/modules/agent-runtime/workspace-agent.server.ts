import { existsSync, readFileSync } from "node:fs";
import { findSpecializedAgent, SPECIALIZED_AGENTS } from "../agents/catalog.ts";
import type {
  AgentCapabilityPermissions,
  CustomAgentRecord,
  CustomAgentToolPermissionRecord,
} from "../agents/types.ts";
import {
  listWorkspaceTree,
  readWorkspaceFile,
  searchWorkspaceText,
  type WorkspaceTreeNode,
} from "../file-system/workspace-reader.server.ts";
import {
  deleteWorkspaceFileMutation,
  patchWorkspaceFileMutation,
  writeWorkspaceFileMutation,
} from "../file-system/workspace-writer.server.ts";
import {
  discoverAgentMcpTools,
  executeMcpTargetTool,
  McpApprovalRequiredError,
} from "../integrations/mcp-client.server.ts";
import { getMcpServerWithSecrets } from "../integrations/mcp-store.server.ts";
import type { McpAgentToolSpec } from "../integrations/mcp-types.ts";
import { estimateCostUsd, DEFAULT_MODEL_CATALOG } from "../model-gateway/registry.ts";
import {
  resolveExecutionModel,
  streamGatewayCompletion,
  type GatewayKeys,
  type GatewayUserSettingsLike,
} from "../model-gateway/stream.server.ts";
import type { FallbackPolicy, RoutingMode } from "../model-gateway/types.ts";
import {
  listPluginAgentTools,
  executePluginTool,
  resolvePluginToolByQualifiedName,
  type PluginAgentToolDescriptor,
} from "../plugins/registry.server.ts";
import type { SqlClient } from "../projects/projects.server.ts";
import {
  computeApprovalArtifactHash,
  createApprovalRequest,
  getApprovalRequest,
  requireApprovedArtifact,
} from "../security/approvals.server.ts";
import { isProtectedWorkspacePath, resolveSafeWorkspacePath } from "../security/path-guard.ts";
import { redactSecrets } from "../security/redact.ts";
import {
  DEFAULT_AGENT_CAPABILITY_PERMISSIONS,
  type ApprovalRecord,
  type SkillManifest,
} from "../shared/contracts.ts";
import {
  loadWorkspaceAgentsInstructions,
  wrapUntrustedWorkspaceInstructions,
} from "../skills/agents-md.server.ts";
import { getSkillRegistry } from "../skills/registry.server.ts";
import { runRestrictedCommand } from "../terminal/runner.server.ts";
import {
  detectBlueprintFromInstruction,
  formatBlueprintPromptBlock,
} from "./scaffolder-guard.server.ts";

export type WorkspaceChatMode = "ask" | "plan" | "build" | "debug" | "review" | "agent";

export interface AgentToolStepEvent {
  id: string;
  tool: string;
  status: "running" | "done" | "error";
  path?: string;
  summary: string;
  diffPreview?: string;
  approvalId?: string;
}

export interface WorkspaceChangedFile {
  path: string;
  op: "create" | "edit" | "write" | "delete";
}

export interface ParsedToolCall {
  name: string;
  args: Record<string, unknown>;
}

const MAX_AGENT_STEPS = 10;

const CRITICAL_CONFIG_PATTERNS: RegExp[] = [
  /^package\.json$/i,
  /^tsconfig(?:\.[^.]+)?\.json$/i,
  /^vite\.config\.[jt]s$/i,
  /^vite\.desktop\.config\.[jt]s$/i,
  /^next\.config\.[jt]s$/i,
  /^vercel\.json$/i,
  /^wrangler\.toml$/i,
  /^Dockerfile$/i,
  /^electron-builder\.yml$/i,
  /^migrations\/[^/]+\.sql$/i,
  /^\.github\/workflows\/[^/]+\.ya?ml$/i,
];

export function isCriticalConfigPath(relativePath: string): boolean {
  const norm = relativePath.replace(/\\/g, "/").replace(/^\.\//, "");
  return CRITICAL_CONFIG_PATTERNS.some((re) => re.test(norm));
}

function flattenWorkspaceFiles(nodes: WorkspaceTreeNode[], out: string[] = [], limit = 400): string[] {
  for (const n of nodes) {
    if (out.length >= limit) break;
    if (n.kind === "file") {
      out.push(n.path);
    } else if (n.children?.length) {
      flattenWorkspaceFiles(n.children, out, limit);
    }
  }
  return out;
}

const KEY_MANIFEST_PATTERNS = [
  /^package\.json$/i,
  /^tsconfig\.json$/i,
  /^vite\.config\.[jt]s$/i,
  /^next\.config\.[jt]s$/i,
  /^README\.md$/i,
  /^index\.html$/i,
  /^src\/main\.[jt]sx?$/i,
  /^src\/App\.[jt]sx?$/i,
  /^src\/index\.[jt]sx?$/i,
  /^app\/page\.[jt]sx?$/i,
  /^app\/layout\.[jt]sx?$/i,
];

function extractSearchKeywords(prompt: string): string[] {
  const stop = new Set([
    "about",
    "after",
    "build",
    "change",
    "check",
    "clean",
    "code",
    "complete",
    "create",
    "debug",
    "edit",
    "explain",
    "file",
    "files",
    "find",
    "fix",
    "folder",
    "from",
    "have",
    "into",
    "make",
    "need",
    "open",
    "please",
    "project",
    "read",
    "repo",
    "repository",
    "review",
    "should",
    "that",
    "this",
    "update",
    "what",
    "when",
    "where",
    "which",
    "with",
    "work",
    "workspace",
    "would",
    "write",
  ]);
  const tokens = prompt
    .replace(/[^a-zA-Z0-9_./-]/g, " ")
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 3 && !stop.has(t.toLowerCase()));
  return [...new Set(tokens)].slice(0, 6);
}

/**
 * Automatically builds a high-signal initial snapshot of the whole opened workspace folder:
 * complete file list (up to 400 paths), manifest/entrypoint files, and keyword grep hits.
 */
export function buildInitialWorkspaceContext(workspaceRoot: string, userPrompt: string): {
  totalFiles: number;
  treeSummary: string;
  preloadedFiles: Array<{ path: string; content: string }>;
  searchSummary: string;
} {
  const tree = listWorkspaceTree(workspaceRoot, 6);
  const allFiles = flattenWorkspaceFiles(tree.nodes, [], 400);

  const preloaded: Array<{ path: string; content: string }> = [];
  const loadedPaths = new Set<string>();
  let budgetChars = 22_000;

  const tryPreload = (relPath: string, maxChars = 4000) => {
    if (loadedPaths.has(relPath) || budgetChars <= 500) return;
    try {
      const f = readWorkspaceFile(workspaceRoot, relPath);
      const clipped = f.content.slice(0, Math.min(maxChars, budgetChars));
      preloaded.push({ path: f.path, content: clipped });
      loadedPaths.add(relPath);
      budgetChars -= clipped.length;
    } catch {
      /* ignore unreadable or binary files */
    }
  };

  for (const filePath of allFiles) {
    if (KEY_MANIFEST_PATTERNS.some((re) => re.test(filePath))) {
      tryPreload(filePath, 3500);
    }
  }

  const keywords = extractSearchKeywords(userPrompt);
  for (const kw of keywords) {
    const low = kw.toLowerCase();
    for (const filePath of allFiles) {
      if (preloaded.length >= 10) break;
      if (filePath.toLowerCase().includes(low)) {
        tryPreload(filePath, 4000);
      }
    }
  }

  const grepLines: string[] = [];
  for (const kw of keywords.slice(0, 4)) {
    const hits = searchWorkspaceText(workspaceRoot, kw, 12);
    for (const h of hits) {
      if (preloaded.length < 12 && !loadedPaths.has(h.path)) {
        tryPreload(h.path, 3000);
      }
      grepLines.push(`${h.path}:${h.line}: ${h.preview}`);
    }
  }

  if (allFiles.length <= 18) {
    for (const filePath of allFiles) {
      if (budgetChars <= 500 || preloaded.length >= 18) break;
      tryPreload(filePath, 3500);
    }
  }

  const treeSummary =
    allFiles.length === 0
      ? "(Workspace folder is currently empty.)"
      : `${allFiles.join("\n")}${tree.truncated ? "\n... (more files exist; use list_files or search_code to inspect)" : ""}`;

  return {
    totalFiles: allFiles.length,
    treeSummary,
    preloadedFiles: preloaded,
    searchSummary: grepLines.slice(0, 30).join("\n"),
  };
}

/**
 * Parses `<tool_call name="...">{"...":...}</tool_call>` blocks from model output.
 */
export function parseToolCalls(text: string): ParsedToolCall[] {
  const calls: ParsedToolCall[] = [];
  const regex = /<tool_call\s+name=["']?([a-zA-Z0-9_.-]+)["']?\s*>([\s\S]*?)<\/tool_call>/gi;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(text)) !== null) {
    const name = m[1]?.trim() ?? "";
    const rawBody = (m[2] ?? "").trim();
    if (!name) continue;
    let parsed: Record<string, unknown> = {};
    const stripped = rawBody
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```$/i, "")
      .trim();
    if (stripped) {
      try {
        const obj = JSON.parse(stripped) as unknown;
        if (obj && typeof obj === "object" && !Array.isArray(obj)) {
          parsed = obj as Record<string, unknown>;
        }
      } catch {
        continue;
      }
    }
    calls.push({ name, args: parsed });
  }
  return calls;
}

export function stripToolCalls(text: string): string {
  return text
    .replace(/<tool_call\s+name=["']?[a-zA-Z0-9_.-]+["']?\s*>[\s\S]*?<\/tool_call>/gi, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function extractTaggedWriteFences(text: string): Array<{ path: string; content: string }> {
  const out: Array<{ path: string; content: string }> = [];
  const regex = /```[a-zA-Z0-9_-]*:([^\s`\r\n]+)\r?\n([\s\S]*?)```/g;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(text)) !== null) {
    const p = m[1]?.trim().replace(/^\/+/, "");
    const c = m[2] ?? "";
    if (p && !p.includes("..") && out.length < 15) {
      out.push({ path: p, content: c });
    }
  }
  return out;
}

function formatLineNumbered(content: string, startLine = 1, endLine?: number): string {
  const lines = content.split(/\r?\n/);
  const start = Math.max(1, startLine);
  const end = Math.min(lines.length, endLine ?? start + 240);
  const slice = lines.slice(start - 1, end);
  const out = slice.map((line, i) => `${start + i}: ${line}`).join("\n");
  if (end < lines.length) {
    return `${out}\n... (${lines.length - end} more lines; call read_file with startLine=${end + 1})`;
  }
  return out;
}

function resolveCapabilities(
  customAgent?: CustomAgentRecord | null,
  override?: Partial<AgentCapabilityPermissions>,
): AgentCapabilityPermissions {
  return {
    ...DEFAULT_AGENT_CAPABILITY_PERMISSIONS,
    ...(customAgent?.capabilityPermissions ?? {}),
    ...(override ?? {}),
  };
}

function isToolAllowedByPermissions(
  toolName: string,
  caps: AgentCapabilityPermissions,
  toolPermissions?: CustomAgentToolPermissionRecord[],
): { allowed: boolean; reason?: string } {
  const explicit = toolPermissions?.find((p) => p.toolName === toolName);
  if (explicit && !explicit.allowed) {
    return { allowed: false, reason: `Tool "${toolName}" is explicitly disabled in agent toolPermissions.` };
  }

  if (toolName === "list_files" || toolName === "search_code" || toolName === "read_file") {
    if (!caps.read) return { allowed: false, reason: "Workspace read capability is disabled for this agent." };
    const perm = toolPermissions?.find((p) => p.toolName === "workspace_read");
    if (perm && !perm.allowed) return { allowed: false, reason: "workspace_read permission is disabled." };
    return { allowed: true };
  }
  if (toolName === "edit_file" || toolName === "write_file" || toolName === "delete_file") {
    if (!caps.write) return { allowed: false, reason: "Workspace write capability is disabled for this agent." };
    const perm = toolPermissions?.find((p) => p.toolName === "workspace_write");
    if (perm && !perm.allowed) return { allowed: false, reason: "workspace_write permission is disabled." };
    return { allowed: true };
  }
  if (toolName === "run_command") {
    if (!caps.terminal) return { allowed: false, reason: "Terminal capability is disabled for this agent." };
    const perm = toolPermissions?.find((p) => p.toolName === "terminal_build_test");
    if (perm && !perm.allowed) return { allowed: false, reason: "terminal_build_test permission is disabled." };
    return { allowed: true };
  }
  if (toolName.startsWith("mcp__")) {
    if (!caps.mcp) return { allowed: false, reason: "MCP tool capability is disabled for this agent." };
    const perm = toolPermissions?.find((p) => p.toolName === "mcp_scoped_call");
    if (perm && !perm.allowed) return { allowed: false, reason: "mcp_scoped_call permission is disabled." };
    return { allowed: true };
  }
  if (toolName.startsWith("plugin__") || toolName.includes(".")) {
    if (!caps.plugins) return { allowed: false, reason: "Plugin SDK capability is disabled for this agent." };
    return { allowed: true };
  }
  return { allowed: true };
}

function selectActiveSkills(
  allSkills: SkillManifest[],
  explicitSlugs: string[],
  userPrompt: string,
): SkillManifest[] {
  const enabled = allSkills.filter((s) => s.enabled);
  if (explicitSlugs.length > 0) {
    const slugSet = new Set(explicitSlugs.map((s) => s.trim().toLowerCase()));
    return enabled.filter((s) => slugSet.has(s.slug.toLowerCase()));
  }
  const lowerPrompt = userPrompt.toLowerCase();
  const matched = enabled.filter((s) => {
    if (s.triggers.some((t) => lowerPrompt.includes(t.toLowerCase()))) return true;
    if (s.tags.some((t) => lowerPrompt.includes(t.toLowerCase()))) return true;
    return false;
  });
  return matched.slice(0, 3);
}

async function resolveWorkspaceAgentApproval(params: {
  userId?: string;
  projectId?: string;
  actionType: string;
  authorityLevel: 1 | 2 | 3 | 4 | 5;
  target: string;
  payloadPreview: string;
  artifactHash: string;
  approvalId?: string | null;
  approvedPaths?: ReadonlySet<string>;
  sqlOverride?: SqlClient;
  onApprovalRequired?: (approval: ApprovalRecord) => void;
}): Promise<{ approved: true } | { approved: false; approval?: ApprovalRecord; error: string }> {
  if (params.approvedPaths?.has(params.target)) {
    return { approved: true };
  }
  if (!params.userId) {
    return {
      approved: false,
      error: `Authenticated session and explicit human approval required for ${params.actionType} on "${params.target}".`,
    };
  }
  if (params.approvalId?.trim()) {
    await requireApprovedArtifact(
      {
        approvalId: params.approvalId.trim(),
        userId: params.userId,
        artifactHash: params.artifactHash,
        source: "workspace_agent",
      },
      params.sqlOverride,
    );
    return { approved: true };
  }
  const approval = await createApprovalRequest(
    {
      userId: params.userId,
      projectId: params.projectId ?? null,
      source: "workspace_agent",
      actionType: params.actionType,
      authorityLevel: params.authorityLevel,
      target: params.target,
      payloadPreview: redactSecrets(params.payloadPreview),
      artifactHash: params.artifactHash,
    },
    params.sqlOverride,
  );
  params.onApprovalRequired?.(approval);
  return {
    approved: false,
    approval,
    error: `Human approval required (${approval.id}) before ${params.actionType} on "${params.target}".`,
  };
}

export async function runWorkspaceAgentTurn(options: {
  workspaceRoot: string;
  userId?: string;
  projectId?: string;
  sqlOverride?: SqlClient;
  chatMode: WorkspaceChatMode;
  agentId?: string;
  customAgent?: CustomAgentRecord | null;
  capabilityPermissions?: Partial<AgentCapabilityPermissions>;
  toolPermissions?: CustomAgentToolPermissionRecord[];
  skillSlugs?: string[];
  mcpServerIds?: string[];
  agentsRules?: string;
  routingMode: RoutingMode;
  preferredModelId?: string;
  fallbackPolicy?: FallbackPolicy;
  userSettings?: GatewayUserSettingsLike | null;
  temperature?: number;
  maxTokens?: number;
  approvalId?: string | null;
  approvedPaths?: ReadonlySet<string>;
  keys: GatewayKeys;
  messages: Array<{ role: "system" | "user" | "assistant"; content: string }>;
  userPrompt: string;
  connectorPrompt?: string;
  signal?: AbortSignal;
  onStatus?: (text: string) => void;
  onStep?: (step: AgentToolStepEvent) => void;
  onDelta?: (chunk: string) => void;
  onReasoning?: (chunk: string) => void;
  onMeta?: (meta: { provider: string; model: string; fallbackFrom?: string }) => void;
  onApprovalRequired?: (approval: ApprovalRecord) => void;
  fetchImpl?: typeof fetch;
}): Promise<{
  ok: boolean;
  text: string;
  reasoning?: string;
  provider: string;
  model: string;
  fallbackFrom?: string;
  promptTokens: number;
  completionTokens: number;
  usageSource: "provider" | "estimated";
  estimatedCostUsd: number;
  changedFiles: WorkspaceChangedFile[];
  pendingApprovals?: ApprovalRecord[];
  error?: string;
}> {
  const caps = resolveCapabilities(options.customAgent, options.capabilityPermissions);
  const toolPermissions = options.toolPermissions ?? options.customAgent?.toolPermissions ?? [];
  const canWrite = options.chatMode !== "ask" && options.chatMode !== "plan" && caps.write;
  const stepCounter = { n: 0 };
  const nextStepId = () => `step_${++stepCounter.n}`;
  const changedMap = new Map<string, WorkspaceChangedFile>();
  const pendingApprovals: ApprovalRecord[] = [];

  options.onStatus?.("Scanning workspace, AGENTS.md, skills & tool bindings...");
  const snapshot = buildInitialWorkspaceContext(options.workspaceRoot, options.userPrompt);
  options.onStep?.({
    id: nextStepId(),
    tool: "list_files",
    status: "done",
    summary: `Indexed workspace folder (${snapshot.totalFiles} files, preloaded ${snapshot.preloadedFiles.length} key file(s))`,
  });

  const specialist = options.customAgent
    ? {
        id: options.customAgent.slug,
        name: options.customAgent.name,
        role: options.customAgent.role,
        systemPrompt: options.customAgent.systemPrompt,
      }
    : options.agentId
      ? (SPECIALIZED_AGENTS.find((a) => a.id === options.agentId) ?? findSpecializedAgent("supervisor"))
      : findSpecializedAgent("supervisor");

  // 1. Load workspace AGENTS.md / AGENT.md instructions ([UNTRUSTED_WORKSPACE_INSTRUCTIONS]-wrapped)
  const agentsInstructionSet = loadWorkspaceAgentsInstructions(options.workspaceRoot);
  const customRulesText = (options.agentsRules ?? options.customAgent?.agentsRules ?? "").trim();
  const customRulesBlock = customRulesText
    ? wrapUntrustedWorkspaceInstructions(`<!-- custom-agent-rules -->\n${customRulesText}`)
    : "";

  // 2. Load active SkillManifests from SkillRegistry
  const skillRegistry = getSkillRegistry({ workspaceRoot: options.workspaceRoot });
  const allSkills = await skillRegistry
    .listSkills({ userId: options.userId ?? null, sqlOverride: options.sqlOverride, enabledOnly: true })
    .catch(() => []);
  const explicitSkillSlugs = options.skillSlugs ?? options.customAgent?.skillSlugs ?? [];
  const activeSkills = selectActiveSkills(allSkills, explicitSkillSlugs, options.userPrompt);
  const skillsPromptBlock = activeSkills.length > 0
    ? activeSkills
        .map(
          (skill) =>
            `### Skill: ${skill.name} (${skill.slug} v${skill.version})\n${skill.instructions.slice(0, 3200)}`,
        )
        .join("\n\n")
    : "";

  // 3. Discover bound MCP tools & Plugin SDK tools filtered by permissions
  const mcpServerIds = options.mcpServerIds ?? options.customAgent?.mcpServerIds ?? [];
  const mcpTools: McpAgentToolSpec[] =
    caps.mcp && options.userId
      ? await discoverAgentMcpTools(options.userId, {
          serverIds: mcpServerIds.length > 0 ? mcpServerIds : undefined,
          sql: options.sqlOverride,
          fetchImpl: options.fetchImpl,
        }).catch(() => [])
      : [];
  const mcpToolMap = new Map(mcpTools.map((t) => [t.qualifiedName, t]));

  const pluginTools: PluginAgentToolDescriptor[] = caps.plugins ? listPluginAgentTools() : [];
  const pluginToolMap = new Map(pluginTools.map((t) => [t.agentToolName, t]));

  // 4. Build permission-filtered tool specification
  const toolLines: string[] = [];
  if (caps.read) {
    toolLines.push(
      `1. list_files — {"path":"relative/subdir"} -> lists files inside the folder`,
      `2. search_code — {"query":"text"} -> searches across EVERY file in the folder`,
      `3. read_file — {"path":"relative/file","startLine":1,"endLine":250} -> reads file contents with line numbers`,
    );
  }
  if (canWrite) {
    toolLines.push(
      `4. edit_file — {"path":"relative/file","target":"exact existing snippet","replacement":"new snippet"} -> modifies an existing file directly on disk`,
      `5. write_file — {"path":"relative/file","content":"complete file content"} -> creates or replaces a file directly on disk`,
      `6. delete_file — {"path":"relative/file"} -> deletes a file from the workspace (HITL approval gated)`,
    );
  }
  if (canWrite && caps.terminal) {
    toolLines.push(
      `7. run_command — {"command":"npm run typecheck"} -> runs read/test/typecheck/lint/build verification in the workspace`,
    );
  }
  for (const mt of mcpTools.slice(0, 24)) {
    toolLines.push(
      `- ${mt.qualifiedName} — MCP (${mt.serverName}${mt.isMutating ? ", mutating/HITL" : ", read-only"}): ${mt.description}`,
    );
  }
  for (const pt of pluginTools.slice(0, 24)) {
    toolLines.push(
      `- ${pt.agentToolName} — Plugin (${pt.pluginId}${pt.requiresApproval ? ", HITL gated" : ""}): ${pt.description}`,
    );
  }

  const toolSpec =
    toolLines.length > 0
      ? [
          canWrite
            ? 'AVAILABLE WORKSPACE TOOLS (call using <tool_call name="TOOL">JSON</tool_call>):'
            : 'AVAILABLE READ-ONLY WORKSPACE TOOLS (call using <tool_call name="TOOL">JSON</tool_call>):',
          ...toolLines,
          "",
          canWrite
            ? [
                "STRICT EXECUTION RULES:",
                "- Read any additional files you need before editing using read_file / search_code so your edits match exact imports, types, and formatting.",
                "- Whenever asked to create, fix, refactor, style, or change anything in this project/folder, APPLY the real edits immediately with edit_file or write_file — do NOT just print code snippets without writing them to disk!",
                "- After making code changes, run verification via run_command if scripts exist (e.g. typecheck/lint/test).",
                "- Only emit final response prose (without <tool_call> tags) once ALL needed reads, writes, and checks are complete.",
              ].join("\n")
            : `Mode "${options.chatMode}" is read-only. Inspect all necessary files thoroughly before answering. Do not fabricate files or claim edits were written.`,
        ].join("\n")
      : `Mode "${options.chatMode}" has no active workspace mutation tools enabled. Answer accurately without fabricating file edits.`;

  const blueprint = canWrite ? detectBlueprintFromInstruction(options.userPrompt) : null;
  const initialFilesBlock = snapshot.preloadedFiles
    .map((f) => `--- FILE: ${f.path} ---\n${formatLineNumbered(f.content, 1, 220)}`)
    .join("\n\n");

  const systemContent = [
    `You are THRYVEXA Autonomous Software Engineer (Traya Yukti Core · Build Beyond Limits).`,
    `Agent Persona: ${specialist.name} (${specialist.role}). Mode: ${options.chatMode.toUpperCase()}.`,
    options.customAgent ? `Custom Agent Instructions:\n${options.customAgent.systemPrompt}` : specialist.systemPrompt,
    agentsInstructionSet.wrappedPromptBlock,
    customRulesBlock,
    skillsPromptBlock ? `ACTIVE SKILLS:\n${skillsPromptBlock}` : "",
    blueprint ? formatBlueprintPromptBlock(blueprint) : "",
    toolSpec,
    `ACTIVE WORKSPACE ROOT: ${options.workspaceRoot}`,
    `COMPLETE WORKSPACE FILE TREE (${snapshot.totalFiles} files):\n${snapshot.treeSummary}`,
    snapshot.searchSummary ? `AUTO-MATCHED CODE SEARCH HITS:\n${snapshot.searchSummary}` : "",
    initialFilesBlock ? `PRELOADED WORKSPACE FILES:\n${initialFilesBlock}` : "",
    options.connectorPrompt || "",
  ]
    .filter(Boolean)
    .join("\n\n");

  const transcript: Array<{ role: "system" | "user" | "assistant"; content: string }> = [
    { role: "system", content: systemContent },
    ...options.messages.filter((m) => m.role !== "system"),
  ];

  const resolvedModel = resolveExecutionModel({
    customAgentModelId: options.customAgent?.modelId,
    preferredModelId: options.preferredModelId,
    roleId: options.customAgent ? undefined : specialist.id,
    mode: options.routingMode,
    fallbackPolicy: options.fallbackPolicy,
    userSettings: options.userSettings,
  });

  let totalPromptTokens = 0;
  let totalCompletionTokens = 0;
  let totalCostUsd = 0;
  let finalProvider = "none";
  let finalModel = resolvedModel.modelId || options.preferredModelId || "unknown";
  let finalFallbackFrom: string | undefined;
  let finalUsageSource: "provider" | "estimated" = "estimated";
  let combinedReasoning = "";
  let finalText = "";

  const effectiveMaxTokens =
    options.maxTokens ?? options.customAgent?.maxTokens ?? (canWrite ? 6000 : 3200);
  const effectiveTemp =
    options.temperature ?? options.customAgent?.temperature ?? (canWrite ? 0.25 : 0.35);

  for (let step = 0; step < MAX_AGENT_STEPS; step += 1) {
    if (options.signal?.aborted) {
      return {
        ok: false,
        text: finalText,
        reasoning: combinedReasoning || undefined,
        provider: finalProvider,
        model: finalModel,
        fallbackFrom: finalFallbackFrom,
        promptTokens: totalPromptTokens,
        completionTokens: totalCompletionTokens,
        usageSource: finalUsageSource,
        estimatedCostUsd: Number(totalCostUsd.toFixed(8)),
        changedFiles: [...changedMap.values()],
        pendingApprovals: pendingApprovals.length > 0 ? pendingApprovals : undefined,
        error: "Execution aborted by client.",
      };
    }

    options.onStatus?.(
      step === 0 ? "Analyzing workspace & streaming response..." : `Executing workspace step ${step + 1}...`,
    );

    let reply = "";
    let stepReasoning = "";
    let stepPromptTokens = 0;
    let stepCompletionTokens = 0;
    let stepUsageSource: "provider" | "estimated" = "estimated";
    let stepProvider = finalProvider;
    let stepModel = finalModel;
    let stepFallbackFrom: string | undefined;

    // Stream via streamGatewayCompletion, holding back only a small lookahead so <tool_call> XML never leaks to onDelta
    const LOOKAHEAD_CHARS = 24;
    let deltaBuffer = "";
    let emittedLiveChars = 0;
    let suppressLiveDelta = false;

    try {
      for await (const chunk of streamGatewayCompletion(
        {
          messages: transcript,
          mode: resolvedModel.routingMode,
          preferredModelId: options.preferredModelId,
          customAgentModelId: options.customAgent?.modelId,
          roleId: options.customAgent ? undefined : specialist.id,
          fallbackPolicy: resolvedModel.fallbackPolicy,
          userSettings: options.userSettings,
          userId: options.userId,
          taskComplexity: step === 0 ? "high" : "medium",
          keys: options.keys,
          maxTokens: effectiveMaxTokens,
          temperature: effectiveTemp,
          timeoutMs: 60_000,
          fetchImpl: options.fetchImpl,
          signal: options.signal,
        },
        { signal: options.signal, sql: options.sqlOverride },
      )) {
        if (chunk.type === "meta") {
          stepProvider = chunk.provider;
          stepModel = chunk.model;
          stepFallbackFrom = chunk.fallbackFrom;
          options.onMeta?.({
            provider: chunk.provider,
            model: chunk.model,
            fallbackFrom: chunk.fallbackFrom,
          });
        } else if (chunk.type === "reasoning") {
          stepReasoning += chunk.text;
          options.onReasoning?.(chunk.text);
        } else if (chunk.type === "delta") {
          reply += chunk.text;
          if (!suppressLiveDelta) {
            deltaBuffer += chunk.text;
            if (deltaBuffer.includes("<tool_call") || /```[a-zA-Z0-9_-]+:/.test(deltaBuffer)) {
              suppressLiveDelta = true;
            } else if (deltaBuffer.length > LOOKAHEAD_CHARS) {
              const safeChunk = deltaBuffer.slice(0, deltaBuffer.length - LOOKAHEAD_CHARS);
              deltaBuffer = deltaBuffer.slice(deltaBuffer.length - LOOKAHEAD_CHARS);
              emittedLiveChars += safeChunk.length;
              options.onDelta?.(safeChunk);
            }
          }
        } else if (chunk.type === "usage") {
          stepPromptTokens = chunk.promptTokens;
          stepCompletionTokens = chunk.completionTokens;
          stepUsageSource = chunk.source;
        }
      }
    } catch (streamErr) {
      if (finalText.trim()) break;
      return {
        ok: false,
        text: "",
        reasoning: combinedReasoning || undefined,
        provider: stepProvider,
        model: stepModel,
        fallbackFrom: stepFallbackFrom,
        promptTokens: totalPromptTokens,
        completionTokens: totalCompletionTokens,
        usageSource: finalUsageSource,
        estimatedCostUsd: Number(totalCostUsd.toFixed(8)),
        changedFiles: [...changedMap.values()],
        pendingApprovals: pendingApprovals.length > 0 ? pendingApprovals : undefined,
        error: redactSecrets(
          streamErr instanceof Error ? streamErr.message : "Workspace AI provider request failed.",
        ),
      };
    }

    totalPromptTokens += stepPromptTokens;
    totalCompletionTokens += stepCompletionTokens;
    const desc = DEFAULT_MODEL_CATALOG.find((d) => d.id === stepModel);
    if (stepProvider !== "ollama" && desc) {
      totalCostUsd += estimateCostUsd(desc.pricing, stepPromptTokens, stepCompletionTokens);
    }
    finalProvider = stepProvider;
    finalModel = stepModel;
    if (stepFallbackFrom) finalFallbackFrom = stepFallbackFrom;
    finalUsageSource = stepUsageSource;
    if (stepReasoning) {
      combinedReasoning += (combinedReasoning ? "\n" : "") + stepReasoning;
    }

    const toolCalls = parseToolCalls(reply);

    if (toolCalls.length === 0) {
      const cleanProse = stripToolCalls(reply);
      if (canWrite && changedMap.size === 0) {
        const tagged = extractTaggedWriteFences(cleanProse);
        for (const blk of tagged) {
          const sid = nextStepId();
          try {
            const safe = resolveSafeWorkspacePath(options.workspaceRoot, blk.path);
            if (isProtectedWorkspacePath(safe.relativePath).protected) {
              throw new Error(`Protected path cannot be modified: ${safe.relativePath}`);
            }
            const existed = existsSync(safe.absolutePath);
            if (existed && isCriticalConfigPath(safe.relativePath)) {
              const artifactHash = computeApprovalArtifactHash({
                op: "protected_config_overwrite",
                path: safe.relativePath,
                content: blk.content,
              });
              const gate = await resolveWorkspaceAgentApproval({
                userId: options.userId,
                projectId: options.projectId,
                actionType: "protected_config_overwrite",
                authorityLevel: 4,
                target: safe.relativePath,
                payloadPreview: blk.content.slice(0, 1200),
                artifactHash,
                approvalId: options.approvalId,
                approvedPaths: options.approvedPaths,
                sqlOverride: options.sqlOverride,
                onApprovalRequired: (a) => {
                  pendingApprovals.push(a);
                  options.onApprovalRequired?.(a);
                },
              });
              if (!gate.approved) {
                options.onStep?.({
                  id: sid,
                  tool: "write_file",
                  status: "error",
                  path: safe.relativePath,
                  summary: gate.error,
                  approvalId: gate.approval?.id,
                });
                continue;
              }
            }
            if (options.userId && options.projectId) {
              await writeWorkspaceFileMutation({
                userId: options.userId,
                projectId: options.projectId,
                workspaceRoot: options.workspaceRoot,
                path: blk.path,
                content: blk.content,
                mode: existed ? "write" : "create",
                agentId: specialist.id,
                sqlOverride: options.sqlOverride,
              });
            } else {
              const { mkdirSync, writeFileSync } = await import("node:fs");
              const { dirname } = await import("node:path");
              mkdirSync(dirname(safe.absolutePath), { recursive: true });
              writeFileSync(safe.absolutePath, blk.content, "utf8");
            }
            const op = existed ? "write" : "create";
            changedMap.set(safe.relativePath, { path: safe.relativePath, op });
            options.onStep?.({
              id: sid,
              tool: op === "create" ? "write_file" : "edit_file",
              status: "done",
              path: safe.relativePath,
              summary: `${op === "create" ? "Created" : "Updated"} ${safe.relativePath}`,
            });
          } catch (writeErr) {
            options.onStep?.({
              id: sid,
              tool: "write_file",
              status: "error",
              path: blk.path,
              summary: writeErr instanceof Error ? writeErr.message : `Failed writing ${blk.path}`,
            });
          }
        }
      }

      finalText = cleanProse || reply;
      if (!suppressLiveDelta && deltaBuffer) {
        options.onDelta?.(deltaBuffer);
      } else if (suppressLiveDelta || emittedLiveChars === 0) {
        if (finalText && emittedLiveChars < finalText.length) {
          options.onDelta?.(finalText.slice(emittedLiveChars));
        }
      }
      break;
    }

    // Execute every parsed tool call and feed results back to model
    transcript.push({ role: "assistant", content: reply });
    const toolResultBlocks: string[] = [];

    for (const tc of toolCalls) {
      const sid = nextStepId();
      const targetPath = typeof tc.args.path === "string" ? tc.args.path.trim() : undefined;

      try {
        const permCheck = isToolAllowedByPermissions(tc.name, caps, toolPermissions);
        if (!permCheck.allowed) {
          throw new Error(permCheck.reason || `Tool "${tc.name}" is not permitted.`);
        }

        if (tc.name === "list_files") {
          const subdir = targetPath?.replace(/^\/+/, "") || "";
          const rootTarget = subdir
            ? resolveSafeWorkspacePath(options.workspaceRoot, subdir).absolutePath
            : options.workspaceRoot;
          const depth = typeof tc.args.maxDepth === "number" ? Math.min(Math.max(tc.args.maxDepth, 1), 6) : 4;
          const subTree = listWorkspaceTree(rootTarget, depth);
          const paths = flattenWorkspaceFiles(subTree.nodes, [], 250).map((p) => (subdir ? `${subdir}/${p}` : p));
          options.onStep?.({
            id: sid,
            tool: "list_files",
            status: "done",
            path: subdir || ".",
            summary: `Listed ${paths.length} file(s) in ${subdir || "workspace root"}`,
          });
          toolResultBlocks.push(`[TOOL_RESULT list_files ${subdir || "."}]\n${paths.join("\n") || "(empty directory)"}`);
        } else if (tc.name === "search_code") {
          const query = String(tc.args.query ?? "").trim();
          const hits = searchWorkspaceText(options.workspaceRoot, query, 40);
          options.onStep?.({
            id: sid,
            tool: "search_code",
            status: "done",
            summary: `Searched "${query}" (${hits.length} match${hits.length === 1 ? "" : "es"})`,
          });
          const body =
            hits.length > 0
              ? hits.map((h) => `${h.path}:${h.line}:${h.column}: ${h.preview}`).join("\n")
              : "(no matches)";
          toolResultBlocks.push(`[TOOL_RESULT search_code "${query}"]\n${body}`);
        } else if (tc.name === "read_file") {
          if (!targetPath) throw new Error("read_file requires path");
          const file = readWorkspaceFile(options.workspaceRoot, targetPath);
          const startLine = typeof tc.args.startLine === "number" ? tc.args.startLine : 1;
          const endLine = typeof tc.args.endLine === "number" ? tc.args.endLine : undefined;
          options.onStep?.({
            id: sid,
            tool: "read_file",
            status: "done",
            path: file.path,
            summary: `Read ${file.path} (${file.size} bytes)`,
          });
          toolResultBlocks.push(
            `[TOOL_RESULT read_file ${file.path}]\n${formatLineNumbered(file.content, startLine, endLine)}`,
          );
        } else if (tc.name === "edit_file") {
          if (!canWrite) throw new Error(`Mode "${options.chatMode}" is read-only. Switch to Agent or Build mode to edit.`);
          if (!targetPath) throw new Error("edit_file requires path");
          const target = String(tc.args.target ?? "");
          const replacement = String(tc.args.replacement ?? "");
          if (!target) throw new Error("edit_file requires non-empty target snippet");
          const safe = resolveSafeWorkspacePath(options.workspaceRoot, targetPath);
          if (isProtectedWorkspacePath(safe.relativePath).protected) {
            throw new Error(`Protected path cannot be modified: ${safe.relativePath}`);
          }
          if (existsSync(safe.absolutePath) && isCriticalConfigPath(safe.relativePath)) {
            const artifactHash = computeApprovalArtifactHash({
              op: "protected_config_overwrite",
              path: safe.relativePath,
              target,
              replacement,
            });
            const gate = await resolveWorkspaceAgentApproval({
              userId: options.userId,
              projectId: options.projectId,
              actionType: "protected_config_overwrite",
              authorityLevel: 4,
              target: safe.relativePath,
              payloadPreview: `edit_file ${safe.relativePath}\n-${target.slice(0, 400)}\n+${replacement.slice(0, 400)}`,
              artifactHash,
              approvalId: options.approvalId,
              approvedPaths: options.approvedPaths,
              sqlOverride: options.sqlOverride,
              onApprovalRequired: (a) => {
                pendingApprovals.push(a);
                options.onApprovalRequired?.(a);
              },
            });
            if (!gate.approved) {
              options.onStep?.({
                id: sid,
                tool: "edit_file",
                status: "error",
                path: safe.relativePath,
                summary: gate.error,
                approvalId: gate.approval?.id,
              });
              toolResultBlocks.push(`[TOOL_RESULT edit_file ${safe.relativePath}]\nAPPROVAL_REQUIRED: ${gate.error}`);
              continue;
            }
          }

          if (options.userId && options.projectId) {
            const mutated = await patchWorkspaceFileMutation({
              userId: options.userId,
              projectId: options.projectId,
              workspaceRoot: options.workspaceRoot,
              path: targetPath,
              search: target,
              replace: replacement,
              agentId: specialist.id,
              sqlOverride: options.sqlOverride,
            });
            changedMap.set(mutated.file.path, { path: mutated.file.path, op: "edit" });
            options.onStep?.({
              id: sid,
              tool: "edit_file",
              status: "done",
              path: mutated.file.path,
              summary: `Edited ${mutated.file.path}`,
              diffPreview: mutated.changeSet.diffs[0]?.unifiedDiff?.slice(0, 800),
            });
            toolResultBlocks.push(`[TOOL_RESULT edit_file ${mutated.file.path}]\nOK: Applied exact edit on disk.`);
          } else {
            const current = readFileSync(safe.absolutePath, "utf8");
            const idx = current.indexOf(target);
            if (idx === -1) throw new Error("Target snippet not found in file.");
            const updated = current.slice(0, idx) + replacement + current.slice(idx + target.length);
            const { writeFileSync } = await import("node:fs");
            writeFileSync(safe.absolutePath, updated, "utf8");
            changedMap.set(safe.relativePath, { path: safe.relativePath, op: "edit" });
            options.onStep?.({ id: sid, tool: "edit_file", status: "done", path: safe.relativePath, summary: `Edited ${safe.relativePath}` });
            toolResultBlocks.push(`[TOOL_RESULT edit_file ${safe.relativePath}]\nOK: Applied edit.`);
          }
        } else if (tc.name === "write_file") {
          if (!canWrite) throw new Error(`Mode "${options.chatMode}" is read-only. Switch to Agent or Build mode to write files.`);
          if (!targetPath) throw new Error("write_file requires path");
          const content = String(tc.args.content ?? "");
          const safe = resolveSafeWorkspacePath(options.workspaceRoot, targetPath);
          if (isProtectedWorkspacePath(safe.relativePath).protected) {
            throw new Error(`Protected path cannot be modified: ${safe.relativePath}`);
          }
          const existed = existsSync(safe.absolutePath);
          if (existed && isCriticalConfigPath(safe.relativePath)) {
            const artifactHash = computeApprovalArtifactHash({
              op: "protected_config_overwrite",
              path: safe.relativePath,
              content,
            });
            const gate = await resolveWorkspaceAgentApproval({
              userId: options.userId,
              projectId: options.projectId,
              actionType: "protected_config_overwrite",
              authorityLevel: 4,
              target: safe.relativePath,
              payloadPreview: content.slice(0, 1200),
              artifactHash,
              approvalId: options.approvalId,
              approvedPaths: options.approvedPaths,
              sqlOverride: options.sqlOverride,
              onApprovalRequired: (a) => {
                pendingApprovals.push(a);
                options.onApprovalRequired?.(a);
              },
            });
            if (!gate.approved) {
              options.onStep?.({
                id: sid,
                tool: "write_file",
                status: "error",
                path: safe.relativePath,
                summary: gate.error,
                approvalId: gate.approval?.id,
              });
              toolResultBlocks.push(`[TOOL_RESULT write_file ${safe.relativePath}]\nAPPROVAL_REQUIRED: ${gate.error}`);
              continue;
            }
          }

          if (options.userId && options.projectId) {
            const mutated = await writeWorkspaceFileMutation({
              userId: options.userId,
              projectId: options.projectId,
              workspaceRoot: options.workspaceRoot,
              path: targetPath,
              content,
              mode: existed ? "write" : "create",
              agentId: specialist.id,
              sqlOverride: options.sqlOverride,
            });
            const op = existed ? "write" : "create";
            changedMap.set(mutated.file.path, { path: mutated.file.path, op });
            options.onStep?.({
              id: sid,
              tool: "write_file",
              status: "done",
              path: mutated.file.path,
              summary: `${existed ? "Updated" : "Created"} ${mutated.file.path}`,
              diffPreview: mutated.changeSet.diffs[0]?.unifiedDiff?.slice(0, 800),
            });
            toolResultBlocks.push(
              `[TOOL_RESULT write_file ${mutated.file.path}]\nOK: ${existed ? "Updated" : "Created"} ${mutated.file.path} (${mutated.file.size} bytes).`,
            );
          } else {
            const { mkdirSync, writeFileSync } = await import("node:fs");
            const { dirname } = await import("node:path");
            mkdirSync(dirname(safe.absolutePath), { recursive: true });
            writeFileSync(safe.absolutePath, content, "utf8");
            const op = existed ? "write" : "create";
            changedMap.set(safe.relativePath, { path: safe.relativePath, op });
            options.onStep?.({
              id: sid,
              tool: "write_file",
              status: "done",
              path: safe.relativePath,
              summary: `${existed ? "Updated" : "Created"} ${safe.relativePath}`,
            });
            toolResultBlocks.push(`[TOOL_RESULT write_file ${safe.relativePath}]\nOK: Wrote file.`);
          }
        } else if (tc.name === "delete_file") {
          if (!canWrite) throw new Error(`Mode "${options.chatMode}" is read-only.`);
          if (!targetPath) throw new Error("delete_file requires path");
          const safe = resolveSafeWorkspacePath(options.workspaceRoot, targetPath);
          if (isProtectedWorkspacePath(safe.relativePath).protected) {
            throw new Error(`Protected path cannot be deleted: ${safe.relativePath}`);
          }
          const artifactHash = computeApprovalArtifactHash({
            op: "delete_file",
            path: safe.relativePath,
          });
          const gate = await resolveWorkspaceAgentApproval({
            userId: options.userId,
            projectId: options.projectId,
            actionType: "file_delete",
            authorityLevel: 5,
            target: safe.relativePath,
            payloadPreview: `Delete file ${safe.relativePath}`,
            artifactHash,
            approvalId: options.approvalId,
            approvedPaths: options.approvedPaths,
            sqlOverride: options.sqlOverride,
            onApprovalRequired: (a) => {
              pendingApprovals.push(a);
              options.onApprovalRequired?.(a);
            },
          });
          if (!gate.approved) {
            options.onStep?.({
              id: sid,
              tool: "delete_file",
              status: "error",
              path: safe.relativePath,
              summary: gate.error,
              approvalId: gate.approval?.id,
            });
            toolResultBlocks.push(`[TOOL_RESULT delete_file ${safe.relativePath}]\nAPPROVAL_REQUIRED: ${gate.error}`);
            continue;
          }
          if (options.userId && options.projectId) {
            const res = await deleteWorkspaceFileMutation({
              userId: options.userId,
              projectId: options.projectId,
              workspaceRoot: options.workspaceRoot,
              path: targetPath,
              agentId: specialist.id,
              sqlOverride: options.sqlOverride,
            });
            changedMap.set(res.path, { path: res.path, op: "delete" });
            options.onStep?.({ id: sid, tool: "delete_file", status: "done", path: res.path, summary: `Deleted ${res.path}` });
            toolResultBlocks.push(`[TOOL_RESULT delete_file ${res.path}]\nOK: Deleted.`);
          } else {
            throw new Error("Project session required for audited deletion.");
          }
        } else if (tc.name === "run_command") {
          const cmd = String(tc.args.command ?? "").trim();
          const res = await runRestrictedCommand({
            workspaceRoot: options.workspaceRoot,
            command: cmd,
            timeoutMs: 30_000,
          });
          options.onStep?.({
            id: sid,
            tool: "run_command",
            status: res.ok ? "done" : "error",
            summary: `${cmd} -> ${res.ok ? "PASS" : `EXIT ${res.exitCode}`} (${res.durationMs}ms)`,
          });
          toolResultBlocks.push(
            `[TOOL_RESULT run_command "${cmd}"]\nexitCode=${res.exitCode}\nstdout:\n${redactSecrets(res.stdout).slice(0, 2500)}\nstderr:\n${redactSecrets(res.stderr).slice(0, 1500)}`,
          );
        } else if (tc.name.startsWith("mcp__")) {
          if (!options.userId) {
            throw new Error("Authenticated user session required to invoke MCP tools.");
          }
          const mcpSpec = mcpToolMap.get(tc.name);
          if (!mcpSpec) {
            throw new Error(`MCP tool "${tc.name}" is not bound or enabled for this agent.`);
          }
          const resolvedServer = await getMcpServerWithSecrets(
            mcpSpec.serverId,
            options.userId,
            options.sqlOverride,
          );
          try {
            const mcpRes = await executeMcpTargetTool({
              target: resolvedServer.target,
              toolName: mcpSpec.toolName,
              args: tc.args,
              userId: options.userId,
              projectId: options.projectId ?? null,
              approvalId: options.approvalId ?? null,
              sql: options.sqlOverride,
              fetchImpl: options.fetchImpl,
            });
            options.onStep?.({
              id: sid,
              tool: tc.name,
              status: mcpRes.ok ? "done" : "error",
              summary: mcpRes.ok
                ? `MCP ${mcpSpec.serverName}/${mcpSpec.toolName} succeeded`
                : mcpRes.error || `MCP ${mcpSpec.toolName} failed`,
            });
            toolResultBlocks.push(
              `[TOOL_RESULT ${tc.name}]\n${redactSecrets(JSON.stringify(mcpRes.output ?? { error: mcpRes.error })).slice(0, 3000)}`,
            );
          } catch (mcpErr) {
            if (mcpErr instanceof McpApprovalRequiredError) {
              if (mcpErr.approvalId) {
                const app = await getApprovalRequest(mcpErr.approvalId, options.userId, options.sqlOverride).catch(() => null);
                if (app) {
                  pendingApprovals.push(app);
                  options.onApprovalRequired?.(app);
                }
              }
              options.onStep?.({
                id: sid,
                tool: tc.name,
                status: "error",
                summary: mcpErr.message,
                approvalId: mcpErr.approvalId,
              });
              toolResultBlocks.push(
                `[TOOL_RESULT ${tc.name}]\nAPPROVAL_REQUIRED: ${mcpErr.message} (approvalId=${mcpErr.approvalId ?? "pending"})`,
              );
              continue;
            }
            throw mcpErr;
          }
        } else if (tc.name.startsWith("plugin__") || pluginToolMap.has(tc.name)) {
          if (!options.userId) {
            throw new Error("Authenticated user session required to invoke Plugin SDK tools.");
          }
          const resolvedPlugin = resolvePluginToolByQualifiedName(tc.name);
          if (!resolvedPlugin) {
            throw new Error(`Plugin tool "${tc.name}" was not found.`);
          }
          const pluginRes = await executePluginTool({
            pluginId: resolvedPlugin.adapter.id,
            toolName: resolvedPlugin.tool.name,
            userId: options.userId,
            args: tc.args,
            projectId: options.projectId ?? null,
            approvalId: options.approvalId ?? null,
            sql: options.sqlOverride,
            fetchImpl: options.fetchImpl,
          });
          if (pluginRes.requiresApproval) {
            if (pluginRes.approvalId) {
              const app = await getApprovalRequest(pluginRes.approvalId, options.userId, options.sqlOverride).catch(() => null);
              if (app) {
                pendingApprovals.push(app);
                options.onApprovalRequired?.(app);
              }
            }
            options.onStep?.({
              id: sid,
              tool: tc.name,
              status: "error",
              summary: pluginRes.summary,
              approvalId: pluginRes.approvalId,
            });
            toolResultBlocks.push(
              `[TOOL_RESULT ${tc.name}]\nAPPROVAL_REQUIRED: ${pluginRes.summary} (approvalId=${pluginRes.approvalId ?? "pending"})`,
            );
            continue;
          }
          options.onStep?.({
            id: sid,
            tool: tc.name,
            status: pluginRes.ok ? "done" : "error",
            summary: pluginRes.summary,
          });
          toolResultBlocks.push(
            `[TOOL_RESULT ${tc.name}]\n${redactSecrets(JSON.stringify({ ok: pluginRes.ok, summary: pluginRes.summary, data: pluginRes.data, error: pluginRes.error })).slice(0, 3000)}`,
          );
        } else {
          options.onStep?.({
            id: sid,
            tool: tc.name,
            status: "error",
            summary: `Unknown tool "${tc.name}"`,
          });
          toolResultBlocks.push(`[TOOL_RESULT ${tc.name}]\nERROR: Unknown tool "${tc.name}".`);
        }
      } catch (err) {
        const errMsg = redactSecrets(err instanceof Error ? err.message : "Tool execution error.");
        options.onStep?.({
          id: sid,
          tool: tc.name,
          status: "error",
          path: targetPath,
          summary: `${tc.name}${targetPath ? ` (${targetPath})` : ""}: ${errMsg}`,
        });
        toolResultBlocks.push(`[TOOL_RESULT ${tc.name}]\nERROR: ${errMsg}`);
      }
    }

    transcript.push({
      role: "user",
      content: `${toolResultBlocks.join("\n\n")}\n\nContinue cleanly. Run more tools if needed, or provide your crisp verified engineering answer with exact files/checks you ran.`,
    });
  }

  return {
    ok: true,
    text: finalText || stripToolCalls("Workspace task completed."),
    reasoning: combinedReasoning || undefined,
    provider: finalProvider,
    model: finalModel,
    fallbackFrom: finalFallbackFrom,
    promptTokens: totalPromptTokens,
    completionTokens: totalCompletionTokens,
    usageSource: finalUsageSource,
    estimatedCostUsd: Number(totalCostUsd.toFixed(8)),
    changedFiles: [...changedMap.values()],
    pendingApprovals: pendingApprovals.length > 0 ? pendingApprovals : undefined,
  };
}
