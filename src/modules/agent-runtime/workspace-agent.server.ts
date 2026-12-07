import { existsSync, readFileSync } from "node:fs";
import { findSpecializedAgent, SPECIALIZED_AGENTS } from "../agents/catalog.ts";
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
import { executeGatewayCompletion, type GatewayKeys } from "../model-gateway/executor.server.ts";
import type { RoutingMode } from "../model-gateway/types.ts";
import type { SqlClient } from "../projects/projects.server.ts";
import { isProtectedWorkspacePath, resolveSafeWorkspacePath } from "../security/path-guard.ts";
import { redactSecrets } from "../security/redact.ts";
import { runRestrictedCommand } from "../terminal/runner.server.ts";

export type WorkspaceChatMode = "ask" | "plan" | "build" | "debug" | "review" | "agent";

export interface AgentToolStepEvent {
  id: string;
  tool: string;
  status: "running" | "done" | "error";
  path?: string;
  summary: string;
  diffPreview?: string;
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

  // 1. Preload manifest & primary entrypoint files
  for (const filePath of allFiles) {
    if (KEY_MANIFEST_PATTERNS.some((re) => re.test(filePath))) {
      tryPreload(filePath, 3500);
    }
  }

  // 2. Preload files whose names or contents match prompt keywords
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

  // 3. If tiny folder (< 10 files) and budget left, load remaining source files so the model sees 100% of the folder!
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
  const regex = /<tool_call\s+name=["']?([a-zA-Z0-9_-]+)["']?\s*>([\s\S]*?)<\/tool_call>/gi;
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
    .replace(/<tool_call\s+name=["']?[a-zA-Z0-9_-]+["']?\s*>[\s\S]*?<\/tool_call>/gi, "")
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

export async function runWorkspaceAgentTurn(options: {
  workspaceRoot: string;
  userId?: string;
  projectId?: string;
  sqlOverride?: SqlClient;
  chatMode: WorkspaceChatMode;
  agentId?: string;
  routingMode: RoutingMode;
  preferredModelId?: string;
  keys: GatewayKeys;
  messages: Array<{ role: "system" | "user" | "assistant"; content: string }>;
  userPrompt: string;
  connectorPrompt?: string;
  onStatus?: (text: string) => void;
  onStep?: (step: AgentToolStepEvent) => void;
  onDelta?: (chunk: string) => void;
  onReasoning?: (chunk: string) => void;
  fetchImpl?: typeof fetch;
}): Promise<{
  ok: boolean;
  text: string;
  reasoning?: string;
  provider: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
  usageSource: "provider" | "estimated";
  estimatedCostUsd: number;
  changedFiles: WorkspaceChangedFile[];
  error?: string;
}> {
  const canWrite = options.chatMode !== "ask" && options.chatMode !== "plan";
  const stepCounter = { n: 0 };
  const nextStepId = () => `step_${++stepCounter.n}`;
  const changedMap = new Map<string, WorkspaceChangedFile>();

  options.onStatus?.("Scanning complete workspace folder...");
  const snapshot = buildInitialWorkspaceContext(options.workspaceRoot, options.userPrompt);
  options.onStep?.({
    id: nextStepId(),
    tool: "list_files",
    status: "done",
    summary: `Indexed workspace folder (${snapshot.totalFiles} files, preloaded ${snapshot.preloadedFiles.length} key file(s))`,
  });

  const specialist = options.agentId
    ? (SPECIALIZED_AGENTS.find((a) => a.id === options.agentId) ?? findSpecializedAgent("supervisor"))
    : findSpecializedAgent("supervisor");

  const toolSpec = canWrite
    ? [
        "AVAILABLE WORKSPACE TOOLS (call using <tool_call name=\"TOOL\">JSON</tool_call>):",
        `1. list_files — {"path":"relative/subdir"} -> lists files inside the folder`,
        `2. search_code — {"query":"text"} -> searches across EVERY file in the folder`,
        `3. read_file — {"path":"relative/file","startLine":1,"endLine":250} -> reads file contents with line numbers`,
        `4. edit_file — {"path":"relative/file","target":"exact existing snippet","replacement":"new snippet"} -> modifies an existing file directly on disk`,
        `5. write_file — {"path":"relative/file","content":"complete file content"} -> creates or replaces a file directly on disk`,
        `6. delete_file — {"path":"relative/file"} -> deletes a file from the workspace`,
        `7. run_command — {"command":"npm run typecheck"} -> runs read/test/typecheck/lint/build verification in the workspace`,
        "",
        "STRICT EXECUTION RULES (ACT LIKE ANTIGRAVITY PRO MAX):",
        "- You have FULL access to the active workspace folder shown below.",
        "- Read any additional files you need before editing using read_file / search_code so your edits match exact imports, types, and formatting.",
        "- Whenever the user asks to create, fix, refactor, style, or change anything in this project/folder, APPLY the real edits immediately with edit_file or write_file — do NOT just print code snippets without writing them to disk!",
        "- If edit_file fails because target doesn't match, read_file that file and retry accurately.",
        "- After making code changes, run a quick verification check via run_command if scripts exist (e.g. typecheck/lint/test), or explain clearly.",
        "- Only emit final response prose (without <tool_call> tags) once ALL needed reads, writes, and checks are complete.",
      ].join("\n")
    : [
        "AVAILABLE READ-ONLY WORKSPACE TOOLS (call using <tool_call name=\"TOOL\">JSON</tool_call>):",
        `1. list_files — {"path":"relative/subdir"} -> inspect subfolders`,
        `2. search_code — {"query":"text"} -> search across all files in the folder`,
        `3. read_file — {"path":"relative/file","startLine":1,"endLine":250} -> read any file with line numbers`,
        "",
        `Mode "${options.chatMode}" is read-only. Inspect all necessary files thoroughly across the folder before answering. Do not fabricate files or claim edits were written.`,
      ].join("\n");

  const initialFilesBlock = snapshot.preloadedFiles
    .map((f) => `--- FILE: ${f.path} ---\n${formatLineNumbered(f.content, 1, 220)}`)
    .join("\n\n");

  const systemContent = [
    `You are THRYVEXA Autonomous Software Engineer (Traya Yukti Core · Build Beyond Limits), operating in Antigravity Pro Max workspace mode.`,
    `Specialist Persona: ${specialist.name} (${specialist.role}). Mode: ${options.chatMode.toUpperCase()}.`,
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

  let totalPromptTokens = 0;
  let totalCompletionTokens = 0;
  let totalCostUsd = 0;
  let finalProvider = "none";
  let finalModel = options.preferredModelId || "unknown";
  let finalUsageSource: "provider" | "estimated" = "estimated";
  let combinedReasoning = "";
  let finalText = "";

  for (let step = 0; step < MAX_AGENT_STEPS; step += 1) {
    options.onStatus?.(step === 0 ? "Analyzing workspace & planning..." : `Executing workspace step ${step + 1}...`);
    const completion = await executeGatewayCompletion({
      messages: transcript,
      mode: options.routingMode,
      preferredModelId: options.preferredModelId,
      taskComplexity: step === 0 ? "high" : "medium",
      keys: options.keys,
      maxTokens: canWrite ? 6000 : 3200,
      temperature: canWrite ? 0.25 : 0.35,
      timeoutMs: 60_000,
      fetchImpl: options.fetchImpl,
    });

    totalPromptTokens += completion.promptTokens;
    totalCompletionTokens += completion.completionTokens;
    totalCostUsd += completion.estimatedCostUsd;
    finalProvider = completion.provider;
    finalModel = completion.model;
    if (completion.usageSource) finalUsageSource = completion.usageSource;
    if (completion.reasoning) {
      combinedReasoning += (combinedReasoning ? "\n" : "") + completion.reasoning;
      options.onReasoning?.(completion.reasoning);
    }

    if (!completion.ok) {
      if (finalText.trim()) break;
      return {
        ok: false,
        text: "",
        reasoning: combinedReasoning || undefined,
        provider: finalProvider,
        model: finalModel,
        promptTokens: totalPromptTokens,
        completionTokens: totalCompletionTokens,
        usageSource: finalUsageSource,
        estimatedCostUsd: totalCostUsd,
        changedFiles: [...changedMap.values()],
        error: completion.error || "Workspace AI provider request failed.",
      };
    }

    const reply = completion.text || "";
    const toolCalls = parseToolCalls(reply);

    // Fallback: if in writable mode the model returned ```lang:path/to/file code blocks instead of <tool_call>, write them to disk automatically!
    if (toolCalls.length === 0) {
      const cleanProse = stripToolCalls(reply);
      if (canWrite && changedMap.size === 0) {
        const tagged = extractTaggedWriteFences(cleanProse);
        for (const blk of tagged) {
          const sid = nextStepId();
          try {
            const existed = existsSync(resolveSafeWorkspacePath(options.workspaceRoot, blk.path).absolutePath);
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
              const safe = resolveSafeWorkspacePath(options.workspaceRoot, blk.path);
              const { mkdirSync, writeFileSync } = await import("node:fs");
              const { dirname } = await import("node:path");
              mkdirSync(dirname(safe.absolutePath), { recursive: true });
              writeFileSync(safe.absolutePath, blk.content, "utf8");
            }
            const op = existed ? "write" : "create";
            changedMap.set(blk.path, { path: blk.path, op });
            options.onStep?.({
              id: sid,
              tool: op === "create" ? "write_file" : "edit_file",
              status: "done",
              path: blk.path,
              summary: `${op === "create" ? "Created" : "Updated"} ${blk.path}`,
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
      if (finalText) options.onDelta?.(finalText);
      break;
    }

    // Execute every parsed tool call and feed results back to model
    transcript.push({ role: "assistant", content: reply });
    const toolResultBlocks: string[] = [];

    for (const tc of toolCalls) {
      const sid = nextStepId();
      const targetPath = typeof tc.args.path === "string" ? tc.args.path.trim() : undefined;

      try {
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
            const safe = resolveSafeWorkspacePath(options.workspaceRoot, targetPath);
            if (isProtectedWorkspacePath(safe.relativePath).protected) throw new Error("Protected path.");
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
          const existed = existsSync(safe.absolutePath);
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
            if (isProtectedWorkspacePath(safe.relativePath).protected) throw new Error("Protected path.");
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
    promptTokens: totalPromptTokens,
    completionTokens: totalCompletionTokens,
    usageSource: finalUsageSource,
    estimatedCostUsd: Number(totalCostUsd.toFixed(8)),
    changedFiles: [...changedMap.values()],
  };
}
