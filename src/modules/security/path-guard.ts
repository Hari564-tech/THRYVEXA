import { existsSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, normalize, relative, resolve, sep } from "node:path";

export class PathSecurityError extends Error {
  readonly code: "EMPTY_PATH" | "INVALID_CHARS" | "OUTSIDE_WORKSPACE" | "SYMLINK_ESCAPE";
  constructor(
    code: PathSecurityError["code"],
    message: string,
  ) {
    super(message);
    this.name = "PathSecurityError";
    this.code = code;
  }
}

function normalizeForPlatformCompare(target: string): string {
  const cleaned = normalize(target).replace(/[\\/]+$/, "");
  return process.platform === "win32" ? cleaned.toLowerCase() : cleaned;
}

function isWithinRoot(rootPath: string, candidatePath: string): boolean {
  const rel = relative(normalizeForPlatformCompare(rootPath), normalizeForPlatformCompare(candidatePath));
  if (!rel) return true;
  if (rel.startsWith("..") || isAbsolute(rel)) return false;
  return true;
}

function nearestExistingAncestor(targetPath: string): string {
  let cursor = targetPath;
  while (!existsSync(cursor)) {
    const parent = dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  return cursor;
}

/**
 * Resolves a candidate relative (or sub-workspace) path strictly inside `workspaceRoot`.
 * Rejects traversal, null bytes, URI schemes, UNC paths, and symlink escapes outside the root.
 */
export function resolveSafeWorkspacePath(
  workspaceRoot: string,
  requestedPath: string,
): { absolutePath: string; relativePath: string } {
  const rootAbs = resolve(workspaceRoot);
  const rootReal = existsSync(rootAbs) ? realpathSync(rootAbs) : rootAbs;

  if (typeof requestedPath !== "string" || !requestedPath.trim()) {
    throw new PathSecurityError("EMPTY_PATH", "Path cannot be empty.");
  }
  if (requestedPath.includes("\0") || /[\r\n]/.test(requestedPath)) {
    throw new PathSecurityError("INVALID_CHARS", "Path contains invalid control characters.");
  }
  const trimmed = requestedPath.trim();
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed) || trimmed.startsWith("\\\\")) {
    throw new PathSecurityError("OUTSIDE_WORKSPACE", "URI and UNC paths are rejected.");
  }

  // Strip leading slashes only if not absolute Windows drive; absolute paths must still be inside root.
  const candidateAbs = isAbsolute(trimmed)
    ? resolve(trimmed)
    : resolve(rootAbs, trimmed);

  if (!isWithinRoot(rootAbs, candidateAbs)) {
    throw new PathSecurityError(
      "OUTSIDE_WORKSPACE",
      `Path escapes workspace boundary: ${trimmed}`,
    );
  }

  const ancestor = nearestExistingAncestor(candidateAbs);
  if (existsSync(ancestor)) {
    const ancestorReal = realpathSync(ancestor);
    if (!isWithinRoot(rootReal, ancestorReal)) {
      throw new PathSecurityError(
        "SYMLINK_ESCAPE",
        `Symlink target resolves outside workspace boundary: ${trimmed}`,
      );
    }
  }

  const relPosix = relative(rootAbs, candidateAbs).split(sep).join("/") || ".";
  return { absolutePath: candidateAbs, relativePath: relPosix };
}

const PROTECTED_PATTERNS: Array<{ match: RegExp; reason: string }> = [
  { match: /(?:^|\/)\.env(?:\..+)?$/i, reason: "Environment secret files require explicit manual edit." },
  { match: /(?:^|\/)\.git(?:\/|$)/i, reason: "Direct .git internal object writes are prohibited." },
  { match: /(?:^|\/)\.ssh(?:\/|$)|id_(?:rsa|ed25519|ecdsa)/i, reason: "SSH keys are outside agent write scope." },
  { match: /(?:^|\/)\.grok(?:\/|$)/i, reason: "Platform contract directory requires explicit user action." },
  { match: /(?:^|\/)public\/__grok(?:\/|$)/i, reason: "Platform chrome assets cannot be modified by agents." },
  { match: /\.(?:pem|key|p12|pfx)$/i, reason: "Cryptographic key material is write-protected." },
  { match: /(?:^|\/)\.thryvexa-data(?:\/|$)|(?:^|\/)\.thryvexa-fb-secret$/i, reason: "Local database and session secret material are protected." },
];

/**
 * Checks whether writing or deleting a relative workspace path must be blocked
 * from automatic autonomous agent modification.
 */
export function isProtectedWorkspacePath(relativePath: string): {
  protected: boolean;
  reason?: string;
} {
  const normalized = relativePath.replace(/\\/g, "/").replace(/^\.\//, "");
  for (const rule of PROTECTED_PATTERNS) {
    if (rule.match.test(normalized)) {
      return { protected: true, reason: rule.reason };
    }
  }
  return { protected: false };
}
