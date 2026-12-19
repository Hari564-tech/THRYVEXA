import type { ApprovalAuthorityLevel, CommandSafetyTier } from "../shared/contracts.ts";

export interface CommandClassification {
  tier: CommandSafetyTier;
  reason: string;
  segments: string[];
}

export interface CommandAuthorityClassification extends CommandClassification {
  authorityLevel: ApprovalAuthorityLevel;
}

const BLOCKED_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /(?:^|\s)(?:sudo|su|doas|runas)\b/i, reason: "Privilege escalation commands are blocked." },
  { pattern: /\brm\s+-[^\s]*r[^\s]*f[^\s]*\s+(?:\/|~|\*|\.\.)/i, reason: "Recursive deletion outside target directory is blocked." },
  { pattern: /\b(?:Remove-Item|del|rmdir|rd)\b[^\n]*(?:C:\\|\\Windows|\\Users|\/etc|\/usr|~\/)/i, reason: "System or user-home deletion is blocked." },
  { pattern: /\b(?:mkfs|fdisk|diskpart|format\s+[A-Za-z]:|dd\s+if=)/i, reason: "Low-level disk formatting commands are blocked." },
  { pattern: /(?:\bcurl\b|\bwget\b|\biwr\b|\bInvoke-WebRequest\b)[^\n|]*\|\s*(?:sh|bash|zsh|pwsh|powershell|iex|Invoke-Expression)\b/i, reason: "Remote download piped to shell execution is blocked." },
  { pattern: /\b(?:Invoke-Expression|iex)\s*\(/i, reason: "Dynamic shell expression evaluation is blocked." },
  { pattern: /^(?:powershell|pwsh|cmd(?:\.exe)?|bash|zsh|sh)(?:\s|$)/i, reason: "Interactive sub-shell spawning is blocked by direct-exec policy." },
  { pattern: /\/var\/run\/docker\.sock/i, reason: "Docker socket mounting/access is blocked." },
  { pattern: /(?:~\/\.ssh|\/etc\/shadow|\/etc\/passwd|%USERPROFILE%\\\.ssh)/i, reason: "Credential/system path access is blocked." },
  { pattern: /\b(?:nc|ncat|netcat)\b[^\n]*\s-e\s|\/dev\/tcp\//i, reason: "Reverse shell primitives are blocked." },
  { pattern: /(?:^|\s)(?:cat|type|Get-Content|printenv|env|set)\b[^\n]*\.env\b/i, reason: "Reading .env secret files via shell is blocked." },
  { pattern: /\b(?:curl|wget|Invoke-WebRequest|Invoke-RestMethod|ssh|scp)\b/i, reason: "External network transfer commands are blocked in the direct-exec runner." },
  { pattern: /\b(?:rm|Remove-Item|del|unlink)\b/i, reason: "Direct shell file deletion is blocked; use workspace rollback/delete tools instead." },
  { pattern: /\b(?:wrangler\s+(?:deploy|publish)|vercel\s+(?:--prod|deploy))\b/i, reason: "Direct deployment CLI invocations are blocked here; use Deployment Center." },
  { pattern: /(?:^|\s)[<>]{1,2}\s*[^\s]+/, reason: "Shell I/O redirection is blocked in the shell-free runner." },
];

const APPROVAL_REQUIRED_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /\bgit\s+(?:push|reset\s+--hard|clean\s+-[^\s]*f|rebase|branch\s+-D)\b/i, reason: "Git history rewrite or remote push requires explicit approval." },
  { pattern: /\b(?:npm|pnpm|yarn)\s+(?:publish|install|add|i|update|uninstall)\b/i, reason: "Dependency or registry mutation requires user approval." },
  { pattern: /\bgh\s+pr\s+(?:create|merge)\b/i, reason: "GitHub pull request mutation requires explicit approval." },
];

const SAFE_READ_PATTERNS: RegExp[] = [
  /^git\s+(?:status|diff|log|branch|show|rev-parse)(?:\s|$)/i,
  /^(?:ls|dir|pwd|whoami|which|where|Get-Location)(?:\s|$)/i,
  /^echo(?:\s+[^|;&><$`]+)?$/i,
  /^(?:node|npm|pnpm|tsc|git|gh)\s+(?:-v|--version|version)\s*$/i,
  /^(?:cat|head|tail|Get-Content)\s+[^|;&><$`]+$/i,
  /^(?:rg|grep|findstr|Select-String)\s+[^|;&><$`]+$/i,
];

const POLICY_ALLOWED_BINARIES = new Set([
  "node",
  "npm",
  "npx",
  "pnpm",
  "yarn",
  "git",
  "gh",
  "tsc",
  "eslint",
  "prettier",
  "vitest",
  "playwright",
  "ls",
  "dir",
  "pwd",
  "get-location",
  "echo",
  "cat",
  "head",
  "tail",
  "get-content",
  "whoami",
  "which",
  "where",
]);

const WORKSPACE_BUILD_TEST_PATTERNS: RegExp[] = [
  /^npm\s+(?:test|run\s+(?:dev|build|build:dev|typecheck|lint|format|check:auth|db:migrate))\b/i,
  /^npx\s+(?:tsc\s+--noEmit|eslint\b|prettier\b|vitest\b|playwright\s+test\b)/i,
  /^node\s+(?:--experimental-strip-types\s+)?--test\b/i,
  /^node\s+scripts\/(?:browser-smoke|check-auth-invariant|brand-check|migrate)\.mjs\b/i,
  /^git\s+(?:add|commit|checkout\s+-b|switch\s+-c)\b/i,
];

function splitSegments(raw: string): string[] {
  const segments: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;

  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    const next = raw[i + 1];

    if (quote) {
      if (ch === quote && raw[i - 1] !== "\\") quote = null;
      current += ch;
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }

    if (ch === ";" || (ch === "&" && next === "&") || (ch === "|" && next === "|") || ch === "|") {
      const trimmed = current.trim();
      if (trimmed) segments.push(trimmed);
      current = "";
      if ((ch === "&" && next === "&") || (ch === "|" && next === "|")) i += 1;
      continue;
    }

    current += ch;
  }

  const tail = current.trim();
  if (tail) segments.push(tail);
  return segments;
}

const TIER_RANK: Record<CommandSafetyTier, number> = {
  safe_read: 0,
  workspace_build_test: 1,
  approval_required: 2,
  blocked: 3,
};

/**
 * Classifies a shell command string against NEXUS IDE workspace execution policy.
 * Evaluates full raw command for injection tricks and each chained segment independently,
 * returning the highest-risk tier encountered.
 */
export function classifyCommand(rawCommand: string): CommandClassification {
  const trimmed = rawCommand.trim();
  if (!trimmed) {
    return { tier: "blocked", reason: "Empty command.", segments: [] };
  }
  if (/[\0\r\n]/.test(trimmed) || /`|\$\(/.test(trimmed)) {
    return {
      tier: "blocked",
      reason: "Multi-line or subshell command substitution is blocked.",
      segments: [trimmed],
    };
  }

  for (const rule of BLOCKED_PATTERNS) {
    if (rule.pattern.test(trimmed)) {
      return { tier: "blocked", reason: rule.reason, segments: splitSegments(trimmed) };
    }
  }

  const segments = splitSegments(trimmed);
  let highest: CommandSafetyTier = "safe_read";
  let highestReason = "Read-only inspection command.";

  const bump = (tier: CommandSafetyTier, reason: string) => {
    if (TIER_RANK[tier] > TIER_RANK[highest]) {
      highest = tier;
      highestReason = reason;
    }
  };

  for (const seg of segments) {
    const approvalRule = APPROVAL_REQUIRED_PATTERNS.find((r) => r.pattern.test(seg));
    if (approvalRule) {
      bump("approval_required", approvalRule.reason);
      continue;
    }
    if (WORKSPACE_BUILD_TEST_PATTERNS.some((p) => p.test(seg))) {
      bump("workspace_build_test", "Workspace build, lint, test, or local git command.");
      continue;
    }
    if (SAFE_READ_PATTERNS.some((p) => p.test(seg))) {
      bump("safe_read", "Read-only workspace inspection.");
      continue;
    }
    const firstToken = seg.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
    if (!firstToken || !POLICY_ALLOWED_BINARIES.has(firstToken)) {
      return {
        tier: "blocked",
        reason: `Executable "${firstToken || seg.slice(0, 24)}" is outside the runner allowlist.`,
        segments,
      };
    }
    bump("approval_required", `Unrecognized command requires explicit approval: ${seg.slice(0, 64)}`);
  }

  return { tier: highest, reason: highestReason, segments };
}

const HIGH_RISK_APPROVAL_RE =
  /\b(?:git\s+(?:push|reset\s+--hard|clean\s+-[^\s]*f|rebase|branch\s+-D)|(?:npm|pnpm|yarn)\s+publish)\b/i;

export function getCommandAuthorityLevel(
  classification: CommandClassification,
  rawCommand?: string,
): ApprovalAuthorityLevel {
  switch (classification.tier) {
    case "safe_read":
      return 1;
    case "workspace_build_test":
      return 2;
    case "approval_required":
      if (rawCommand && HIGH_RISK_APPROVAL_RE.test(rawCommand)) {
        return 4;
      }
      return 3;
    case "blocked":
      return 5;
  }
}

export function classifyCommandWithAuthority(rawCommand: string): CommandAuthorityClassification {
  const base = classifyCommand(rawCommand);
  return {
    ...base,
    authorityLevel: getCommandAuthorityLevel(base, rawCommand),
  };
}
