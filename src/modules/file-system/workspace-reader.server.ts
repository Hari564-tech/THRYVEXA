import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join } from "node:path";
import { isProtectedWorkspacePath, resolveSafeWorkspacePath } from "../security/path-guard.ts";
import { redactSecrets } from "../security/redact.ts";

export interface WorkspaceTreeNode {
  name: string;
  path: string;
  kind: "file" | "directory";
  size?: number;
  language?: string;
  children?: WorkspaceTreeNode[];
}

export interface WorkspaceFileContent {
  path: string;
  language: string;
  content: string;
  sha256: string;
  size: number;
}

export interface WorkspaceSearchMatch {
  path: string;
  line: number;
  column: number;
  preview: string;
}

const IGNORED_DIRS = new Set([
  "node_modules",
  ".git",
  ".tanstack",
  ".cache",
  ".vercel",
  ".nitro",
  ".output",
  ".desktop-output",
  ".tmp-builder",
  ".nexus-data",
  ".thryvexa-data",
  "dist",
  "dist-electron",
  "dist-electron-main",
  "npm-cache",
  "attachments",
  "artifacts",
  "screenshots",
]);

const MAX_READ_BYTES = 512 * 1024;
const MAX_SEARCH_FILE_BYTES = 256 * 1024;
const MAX_TREE_ENTRIES = 1500;

export function inferLanguage(filePath: string): string {
  const lower = filePath.toLowerCase();
  if (lower.endsWith("dockerfile")) return "dockerfile";
  const ext = extname(lower);
  switch (ext) {
    case ".ts":
    case ".mts":
    case ".cts":
    case ".tsx":
      return "typescript";
    case ".js":
    case ".mjs":
    case ".cjs":
    case ".jsx":
      return "javascript";
    case ".json":
      return "json";
    case ".css":
      return "css";
    case ".html":
    case ".htm":
      return "html";
    case ".md":
    case ".mdx":
      return "markdown";
    case ".sql":
      return "sql";
    case ".yml":
    case ".yaml":
      return "yaml";
    case ".sh":
      return "shell";
    case ".xml":
    case ".svg":
      return "xml";
    default:
      return "plaintext";
  }
}

function isLikelyBinary(buf: Buffer): boolean {
  const sampleLen = Math.min(buf.length, 4096);
  for (let i = 0; i < sampleLen; i += 1) {
    if (buf[i] === 0) return true;
  }
  return false;
}

export function listWorkspaceTree(
  workspaceRoot: string,
  maxDepth = 5,
): { nodes: WorkspaceTreeNode[]; totalEntries: number; truncated: boolean } {
  let count = 0;
  let truncated = false;

  function walk(currentRel: string, depth: number): WorkspaceTreeNode[] {
    if (depth > maxDepth || count >= MAX_TREE_ENTRIES) {
      if (count >= MAX_TREE_ENTRIES) truncated = true;
      return [];
    }

    const dirAbs = currentRel ? join(workspaceRoot, currentRel) : workspaceRoot;
    let entries;
    try {
      entries = readdirSync(dirAbs, { withFileTypes: true });
    } catch {
      return [];
    }

    entries.sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    const out: WorkspaceTreeNode[] = [];
    for (const entry of entries) {
      if (count >= MAX_TREE_ENTRIES) {
        truncated = true;
        break;
      }
      const rel = currentRel ? `${currentRel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) continue;
        if (isProtectedWorkspacePath(rel).protected) continue;
        count += 1;
        out.push({
          name: entry.name,
          path: rel,
          kind: "directory",
          children: walk(rel, depth + 1),
        });
      } else if (entry.isFile()) {
        if (isProtectedWorkspacePath(rel).protected) continue;
        let size = 0;
        try {
          size = statSync(join(workspaceRoot, rel)).size;
        } catch {
          size = 0;
        }
        count += 1;
        out.push({
          name: entry.name,
          path: rel,
          kind: "file",
          size,
          language: inferLanguage(rel),
        });
      }
    }
    return out;
  }

  return { nodes: walk("", 0), totalEntries: count, truncated };
}

export function readWorkspaceFile(
  workspaceRoot: string,
  requestedPath: string,
): WorkspaceFileContent {
  const safe = resolveSafeWorkspacePath(workspaceRoot, requestedPath);
  const guard = isProtectedWorkspacePath(safe.relativePath);
  if (guard.protected) {
    throw new Error(guard.reason || "File is protected.");
  }

  const stats = statSync(safe.absolutePath);
  if (!stats.isFile()) {
    throw new Error("Target path is not a regular file.");
  }
  if (stats.size > MAX_READ_BYTES) {
    throw new Error(`File exceeds ${Math.round(MAX_READ_BYTES / 1024)} KB view limit.`);
  }

  const buf = readFileSync(safe.absolutePath);
  if (isLikelyBinary(buf)) {
    throw new Error("Binary file preview is not supported in text editor.");
  }

  const rawText = buf.toString("utf8");
  const safeText = redactSecrets(rawText);
  const sha256 = createHash("sha256").update(buf).digest("hex");

  return {
    path: safe.relativePath,
    language: inferLanguage(safe.relativePath),
    content: safeText,
    sha256,
    size: stats.size,
  };
}

export function searchWorkspaceText(
  workspaceRoot: string,
  query: string,
  maxMatches = 60,
): WorkspaceSearchMatch[] {
  const needle = query.trim().toLowerCase();
  if (needle.length < 2) return [];

  const matches: WorkspaceSearchMatch[] = [];

  function scanDir(currentRel: string, depth: number) {
    if (depth > 6 || matches.length >= maxMatches) return;
    const dirAbs = currentRel ? join(workspaceRoot, currentRel) : workspaceRoot;
    let entries;
    try {
      entries = readdirSync(dirAbs, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (matches.length >= maxMatches) break;
      const rel = currentRel ? `${currentRel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name) || isProtectedWorkspacePath(rel).protected) continue;
        scanDir(rel, depth + 1);
      } else if (entry.isFile()) {
        if (isProtectedWorkspacePath(rel).protected) continue;
        const abs = join(workspaceRoot, rel);
        let size = 0;
        try {
          size = statSync(abs).size;
        } catch {
          continue;
        }
        if (size > MAX_SEARCH_FILE_BYTES) continue;

        let buf: Buffer;
        try {
          buf = readFileSync(abs);
        } catch {
          continue;
        }
        if (isLikelyBinary(buf)) continue;

        const lines = redactSecrets(buf.toString("utf8")).split(/\r?\n/);
        for (let idx = 0; idx < lines.length; idx += 1) {
          const lineText = lines[idx];
          const col = lineText.toLowerCase().indexOf(needle);
          if (col !== -1) {
            matches.push({
              path: rel,
              line: idx + 1,
              column: col + 1,
              preview: lineText.trim().slice(0, 180),
            });
            if (matches.length >= maxMatches) break;
          }
        }
      }
    }
  }

  scanDir("", 0);
  return matches;
}
