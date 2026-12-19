import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname } from "node:path";
import { isProtectedWorkspacePath, resolveSafeWorkspacePath } from "../security/path-guard.ts";
import { redactSecrets } from "../security/redact.ts";

export type FullStackBlueprintId =
  | "nextjs-app"
  | "tanstack-fullstack"
  | "express-postgres-api"
  | "vite-react-spa";

export interface BlueprintFileSpec {
  path: string;
  layer: "frontend" | "backend" | "database" | "auth" | "env" | "deploy" | "config";
  purpose: string;
}

export interface ScaffoldingBlueprint {
  id: FullStackBlueprintId;
  name: string;
  description: string;
  techStack: string[];
  files: BlueprintFileSpec[];
  requiredSecurityControls: string[];
  verificationScripts: string[];
}

export interface SecurityFinding {
  severity: "critical" | "high" | "medium";
  ruleId: string;
  file: string;
  line: number;
  message: string;
  snippet: string;
}

export interface ProjectSecurityReport {
  ok: boolean;
  scannedFiles: number;
  criticalCount: number;
  highCount: number;
  mediumCount: number;
  findings: SecurityFinding[];
  summary: string;
}

export const FULLSTACK_BLUEPRINTS: Record<FullStackBlueprintId, ScaffoldingBlueprint> = {
  "nextjs-app": {
    id: "nextjs-app",
    name: "Next.js App Router Full-Stack",
    description:
      "Full-stack Next.js App Router application with typed Route Handlers, Zod validation, Postgres/SQL migrations, auth middleware, and Vercel/Docker deployment configs.",
    techStack: ["Next.js", "React", "TypeScript", "Tailwind CSS", "PostgreSQL", "Zod"],
    files: [
      { path: "package.json", layer: "config", purpose: "Dependencies and typecheck/lint/test/build scripts" },
      { path: "tsconfig.json", layer: "config", purpose: "Strict TypeScript configuration" },
      { path: "src/app/layout.tsx", layer: "frontend", purpose: "Root App Router layout and typography shell" },
      { path: "src/app/page.tsx", layer: "frontend", purpose: "Primary UI entry page with responsive states" },
      { path: "src/components/AppShell.tsx", layer: "frontend", purpose: "Reusable accessible UI shell & interactive states" },
      { path: "src/app/api/health/route.ts", layer: "backend", purpose: "Typed GET health probe endpoint" },
      { path: "src/app/api/items/route.ts", layer: "backend", purpose: "Zod-validated & auth-guarded CRUD API handler" },
      { path: "src/lib/auth.ts", layer: "auth", purpose: "Session/JWT verification middleware for mutating routes" },
      { path: "src/lib/db.ts", layer: "database", purpose: "Parameterized PostgreSQL query pool" },
      { path: "migrations/0001_init.sql", layer: "database", purpose: "Normalized SQL schema with ownership & indexes" },
      { path: ".env.example", layer: "env", purpose: "Placeholder environment variables (never real secrets)" },
      { path: "vercel.json", layer: "deploy", purpose: "Vercel build and routing deployment manifest" },
      { path: "Dockerfile", layer: "deploy", purpose: "Production multi-stage container build" },
    ],
    requiredSecurityControls: [
      "Validate all JSON request bodies with Zod safeParse/parse before use.",
      "Require authenticated session/token checks on all POST/PUT/PATCH/DELETE handlers.",
      "Use parameterized SQL ($1, $2) — never template-string interpolation in SQL.",
      "Never hardcode API keys, JWT secrets, or connection passwords; reference process.env and .env.example.",
    ],
    verificationScripts: ["typecheck", "lint", "test", "build"],
  },
  "tanstack-fullstack": {
    id: "tanstack-fullstack",
    name: "TanStack Start Full-Stack",
    description:
      "Full-stack TanStack Start + React + Nitro application with typed API routes, PostgreSQL migrations, auth guard, and deployment configs.",
    techStack: ["TanStack Start", "React", "TypeScript", "Tailwind CSS", "Nitro", "PostgreSQL", "Zod"],
    files: [
      { path: "package.json", layer: "config", purpose: "Scripts for dev, typecheck, lint, test, build" },
      { path: "tsconfig.json", layer: "config", purpose: "Strict TypeScript settings" },
      { path: "src/router.tsx", layer: "frontend", purpose: "Named getRouter() entrypoint with error boundary" },
      { path: "src/routes/__root.tsx", layer: "frontend", purpose: "Root HTML document shell" },
      { path: "src/routes/index.tsx", layer: "frontend", purpose: "Primary application route & components" },
      { path: "src/routes/api/health.ts", layer: "backend", purpose: "Typed Nitro/TanStack health route" },
      { path: "src/routes/api/items.ts", layer: "backend", purpose: "Zod-validated & auth-protected API route" },
      { path: "src/lib/auth.server.ts", layer: "auth", purpose: "Fail-closed server session middleware" },
      { path: "src/lib/db.server.ts", layer: "database", purpose: "Parameterized database client" },
      { path: "migrations/0001_init.sql", layer: "database", purpose: "SQL schema migration" },
      { path: ".env.example", layer: "env", purpose: "Environment variable template" },
      { path: "vercel.json", layer: "deploy", purpose: "Vercel deployment manifest" },
      { path: "wrangler.toml", layer: "deploy", purpose: "Cloudflare Workers/Pages deployment config" },
      { path: "Dockerfile", layer: "deploy", purpose: "Container deployment file" },
    ],
    requiredSecurityControls: [
      "Validate API inputs with Zod schemas and return 400 on invalid payloads.",
      "Enforce authentication on every mutating route (POST/PUT/PATCH/DELETE).",
      "Use parameterized SQL queries and redact secrets from error logs.",
    ],
    verificationScripts: ["typecheck", "lint", "test", "build"],
  },
  "express-postgres-api": {
    id: "express-postgres-api",
    name: "Express + PostgreSQL API Service",
    description:
      "Typed Express REST API with Zod request validation, auth middleware, parameterized PostgreSQL migrations, and Docker/Cloudflare configs.",
    techStack: ["Express", "TypeScript", "PostgreSQL", "Zod", "Docker"],
    files: [
      { path: "package.json", layer: "config", purpose: "Service scripts (typecheck, lint, test, build, start)" },
      { path: "tsconfig.json", layer: "config", purpose: "TypeScript compiler configuration" },
      { path: "src/server.ts", layer: "backend", purpose: "Express app bootstrap, helmet/CORS, error handler" },
      { path: "src/routes/items.ts", layer: "backend", purpose: "Typed REST endpoints with Zod validation" },
      { path: "src/middleware/auth.ts", layer: "auth", purpose: "Bearer/session authentication middleware" },
      { path: "src/db/pool.ts", layer: "database", purpose: "Parameterized pg Pool wrapper" },
      { path: "migrations/0001_init.sql", layer: "database", purpose: "Relational PostgreSQL schema" },
      { path: ".env.example", layer: "env", purpose: "Documented environment variables" },
      { path: "Dockerfile", layer: "deploy", purpose: "Production Node container" },
      { path: "wrangler.toml", layer: "deploy", purpose: "Edge/worker deployment manifest if proxied" },
    ],
    requiredSecurityControls: [
      "Validate req.body, req.params, and req.query with Zod middleware.",
      "Protect mutating routes with auth middleware.",
      "Parameterize every SQL query; never concatenate user input into SQL.",
    ],
    verificationScripts: ["typecheck", "lint", "test", "build"],
  },
  "vite-react-spa": {
    id: "vite-react-spa",
    name: "Vite + React TypeScript SPA",
    description:
      "Modern Vite + React + Tailwind TypeScript single-page application with client validation, typed API client, and static/edge deployment configs.",
    techStack: ["Vite", "React", "TypeScript", "Tailwind CSS", "Zod"],
    files: [
      { path: "package.json", layer: "config", purpose: "Vite scripts (dev, typecheck, lint, test, build)" },
      { path: "tsconfig.json", layer: "config", purpose: "Strict TypeScript config" },
      { path: "index.html", layer: "frontend", purpose: "HTML shell with viewport and title" },
      { path: "src/main.tsx", layer: "frontend", purpose: "React DOM root mount" },
      { path: "src/App.tsx", layer: "frontend", purpose: "Main application layout & state" },
      { path: "src/components/WorkspaceView.tsx", layer: "frontend", purpose: "Accessible modular UI components" },
      { path: "src/lib/schemas.ts", layer: "backend", purpose: "Shared Zod schemas for client/API contracts" },
      { path: ".env.example", layer: "env", purpose: "VITE_* client environment variable template" },
      { path: "vercel.json", layer: "deploy", purpose: "SPA rewrite & static build manifest" },
      { path: "wrangler.toml", layer: "deploy", purpose: "Cloudflare Pages static deployment config" },
      { path: "Dockerfile", layer: "deploy", purpose: "Nginx/Node static container" },
    ],
    requiredSecurityControls: [
      "Never embed server secrets or private API keys in VITE_* env vars or client bundles.",
      "Avoid eval(), new Function(), and unsanitized dangerouslySetInnerHTML.",
    ],
    verificationScripts: ["typecheck", "lint", "test", "build"],
  },
};

export function listScaffoldingBlueprints(): ScaffoldingBlueprint[] {
  return Object.values(FULLSTACK_BLUEPRINTS);
}

export function getScaffoldingBlueprint(id: FullStackBlueprintId): ScaffoldingBlueprint {
  return FULLSTACK_BLUEPRINTS[id];
}

export function detectBlueprintFromInstruction(instruction: string): ScaffoldingBlueprint | null {
  const lower = instruction.toLowerCase();
  if (!/\b(scaffold|bootstrap|new app|build (?:a|an) (?:full[- ]?stack|web)? ?app|create (?:a|an) (?:full[- ]?stack|web)? ?app|starter|fullstack|full-stack|api service)\b/.test(lower)) {
    return null;
  }
  if (/\bnext(?:\.?js)?\b/.test(lower)) return FULLSTACK_BLUEPRINTS["nextjs-app"];
  if (/\btanstack\b/.test(lower)) return FULLSTACK_BLUEPRINTS["tanstack-fullstack"];
  if (/\bexpress\b|\brest api\b|\bbackend api\b|\bpostgres api\b/.test(lower)) {
    return FULLSTACK_BLUEPRINTS["express-postgres-api"];
  }
  if (/\bvite\b|\bspa\b|\bsingle[- ]page\b/.test(lower)) return FULLSTACK_BLUEPRINTS["vite-react-spa"];
  return FULLSTACK_BLUEPRINTS["tanstack-fullstack"];
}

export function formatBlueprintPromptBlock(blueprint: ScaffoldingBlueprint): string {
  return [
    `FULL-STACK SCAFFOLDING BLUEPRINT: ${blueprint.name} (${blueprint.id})`,
    `Stack: ${blueprint.techStack.join(", ")}`,
    "Target Architecture Layers:",
    ...blueprint.files.map((f) => `- [${f.layer}] ${f.path}: ${f.purpose}`),
    "Mandatory Security Controls:",
    ...blueprint.requiredSecurityControls.map((c) => `- ${c}`),
    `Verification scripts expected in package.json: ${blueprint.verificationScripts.join(", ")}`,
  ].join("\n");
}

const SKIP_SCAN_DIRS = new Set([
  "node_modules",
  ".git",
  ".next",
  ".output",
  ".desktop-output",
  ".vercel",
  ".nitro",
  ".tanstack",
  ".nexus-data",
  "dist",
  "dist-electron",
  "dist-electron-main",
  "build",
  "coverage",
  "screenshots",
]);

const SCANNABLE_EXTS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".sql",
  ".json",
  ".toml",
  ".yml",
  ".yaml",
]);

const MAX_SCAN_FILE_BYTES = 256 * 1024;
const MAX_SCAN_FILES = 400;

interface VirtualSourceFile {
  path: string;
  content: string;
}

function collectWorkspaceSourceFiles(workspaceRoot: string, maxFiles = MAX_SCAN_FILES): VirtualSourceFile[] {
  const files: VirtualSourceFile[] = [];
  if (!workspaceRoot || !existsSync(workspaceRoot)) return files;

  const walk = (relDir: string, depth: number) => {
    if (depth > 6 || files.length >= maxFiles) return;
    let absDir: string;
    try {
      absDir = relDir === "." ? resolveSafeWorkspacePath(workspaceRoot, ".").absolutePath : resolveSafeWorkspacePath(workspaceRoot, relDir).absolutePath;
    } catch {
      return;
    }
    let entries;
    try {
      entries = readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (files.length >= maxFiles) break;
      const rel = relDir === "." ? entry.name : `${relDir}/${entry.name}`;
      if (entry.isDirectory()) {
        if (SKIP_SCAN_DIRS.has(entry.name) || isProtectedWorkspacePath(rel).protected) continue;
        walk(rel, depth + 1);
      } else if (entry.isFile()) {
        if (isProtectedWorkspacePath(rel).protected) continue;
        const ext = extname(entry.name).toLowerCase();
        if (!SCANNABLE_EXTS.has(ext) && entry.name !== "Dockerfile" && entry.name !== ".env.example") {
          continue;
        }
        try {
          const safe = resolveSafeWorkspacePath(workspaceRoot, rel);
          const st = statSync(safe.absolutePath);
          if (!st.isFile() || st.size > MAX_SCAN_FILE_BYTES) continue;
          const content = readFileSync(safe.absolutePath, "utf8");
          if (content.includes("\0")) continue;
          files.push({ path: safe.relativePath, content });
        } catch {
          /* skip unreadable files */
        }
      }
    }
  };

  walk(".", 0);
  return files;
}

const LIVE_SECRET_RULES: Array<{ ruleId: string; label: string; regex: RegExp; severity: SecurityFinding["severity"] }> = [
  {
    ruleId: "SEC001_OPENAI_OR_KEY",
    label: "Hardcoded OpenAI/OpenRouter live API key pattern",
    regex: /\bsk-(?:proj-|svcacct-|or-v1-)?[A-Za-z0-9_-]{20,}\b/,
    severity: "critical",
  },
  {
    ruleId: "SEC002_ANTHROPIC_KEY",
    label: "Hardcoded Anthropic live API key pattern",
    regex: /\bsk-ant-[A-Za-z0-9_-]{16,}\b/,
    severity: "critical",
  },
  {
    ruleId: "SEC003_GOOGLE_KEY",
    label: "Hardcoded Google API key pattern",
    regex: /\bAIza[0-9A-Za-z_-]{20,}\b/,
    severity: "critical",
  },
  {
    ruleId: "SEC004_GITHUB_TOKEN",
    label: "Hardcoded GitHub PAT/token pattern",
    regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
    severity: "critical",
  },
  {
    ruleId: "SEC005_SLACK_TOKEN",
    label: "Hardcoded Slack token or webhook URL",
    regex: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b|https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/_-]{12,}/i,
    severity: "critical",
  },
  {
    ruleId: "SEC006_AWS_KEY",
    label: "Hardcoded AWS access key ID",
    regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
    severity: "critical",
  },
  {
    ruleId: "SEC007_GROQ_XAI_KEY",
    label: "Hardcoded Groq/xAI/Fireworks/Together/Perplexity API key",
    regex: /\b(?:gsk_[A-Za-z0-9_-]{20,}|xai-[A-Za-z0-9_-]{16,}|fw_[A-Za-z0-9_-]{16,}|tgp_v1_[A-Za-z0-9_-]{16,}|pplx-[A-Za-z0-9_-]{16,})\b/,
    severity: "critical",
  },
  {
    ruleId: "SEC008_DB_CREDENTIAL_URI",
    label: "Hardcoded database/broker connection URI with embedded password",
    regex: /(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|rediss?):\/\/[^:\s/'"]+:(?!\[REDACTED)[^@\s'"${}]{4,}@/i,
    severity: "critical",
  },
  {
    ruleId: "SEC009_HARDCODED_SECRET_LITERAL",
    label: "Hardcoded literal secret/password/JWT signing secret",
    regex: /\b(?:JWT_SECRET|AUTH_SECRET|SESSION_SECRET|SIGNING_SECRET|PRIVATE_KEY|API_SECRET)\s*[:=]\s*["'][^"'\s${}]{10,}["']/,
    severity: "high",
  },
];

const UNSAFE_SINK_RULES: Array<{ ruleId: string; message: string; regex: RegExp; severity: SecurityFinding["severity"] }> = [
  {
    ruleId: "SEC010_UNSAFE_EVAL",
    message: "Unsafe dynamic code evaluation via eval() is prohibited.",
    regex: /\beval\s*\(/,
    severity: "high",
  },
  {
    ruleId: "SEC011_NEW_FUNCTION",
    message: "Unsafe dynamic code compilation via new Function() is prohibited.",
    regex: /\bnew\s+Function\s*\(/,
    severity: "high",
  },
  {
    ruleId: "SEC012_SHELL_EXEC_SINK",
    message: "Command execution sink (exec/execSync/shell:true) detected; use execFile/spawn with shell:false and argument arrays.",
    regex: /\b(?:execSync|exec)\s*\(\s*(?:`[^`]*\$\{|[^)]*\+\s*[a-zA-Z_$])|shell\s*:\s*true\b/,
    severity: "high",
  },
];

const SQL_INTERPOLATION_RE =
  /(?:\.query|\.execute|\braw)\s*(?:<[^>]+>)?\s*\(\s*(?:`[^`]*\b(?:SELECT|INSERT|UPDATE|DELETE|WITH)\b[^`]*\$\{(?!clauses|cols|orderBy)[^}]+\}[^`]*`|["'][^"']*\b(?:SELECT|INSERT|UPDATE|DELETE)\b[^"']*["']\s*\+)/i;

function isTestOrDocPath(relPath: string): boolean {
  return /\.(?:test|spec)\.[jt]sx?$/i.test(relPath) || /^docs\//i.test(relPath);
}

function isSecurityDefinitionFile(relPath: string): boolean {
  const norm = relPath.replace(/\\/g, "/");
  return (
    norm.endsWith("src/modules/security/redact.ts") ||
    norm.endsWith("src/modules/agent-runtime/scaffolder-guard.server.ts") ||
    norm.endsWith("src/modules/loop-engine/verifier.server.ts")
  );
}

function isApiHandlerFile(relPath: string): boolean {
  const norm = relPath.replace(/\\/g, "/");
  if (isTestOrDocPath(norm)) return false;
  return (
    /(?:^|\/)(?:src\/)?(?:routes|app)\/api\/.+\.[jt]sx?$/i.test(norm) ||
    /(?:^|\/)pages\/api\/.+\.[jt]sx?$/i.test(norm) ||
    /(?:^|\/)(?:routes|controllers)\/.+\.[jt]sx?$/i.test(norm)
  );
}

function findLineNumber(content: string, index: number): number {
  if (index <= 0) return 1;
  let line = 1;
  for (let i = 0; i < index && i < content.length; i += 1) {
    if (content.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

function extractSnippet(content: string, line: number): string {
  const lines = content.split(/\r?\n/);
  const raw = lines[Math.max(0, line - 1)] ?? "";
  return redactSecrets(raw.trim()).slice(0, 160);
}

function analyzeApiHandlerContent(relPath: string, content: string, findings: SecurityFinding[]): void {
  const hasMutatingHandler =
    /\b(?:POST|PUT|PATCH|DELETE)\s*[:(]|\bexport\s+(?:async\s+)?function\s+(?:POST|PUT|PATCH|DELETE)\b|\b(?:app|router)\.(?:post|put|patch|delete)\s*\(/i.test(
      content,
    );
  if (!hasMutatingHandler) return;

  const isPublicWebhookOrAuth =
    /(?:auth|login|register|signup|webhook|health|oauth|callback)/i.test(relPath);

  // Check Zod / explicit schema validation on body-reading mutating handlers
  const readsBody = /\brequest\.json\s*\(|\breq\.json\s*\(|\breq\.body\b/.test(content);
  const hasValidation =
    /\bsafeParse\b|\b\.parse\s*\(|\bz\.object\b|\bzod\b|validate[A-Z][A-Za-z0-9_]*|InputSchema/.test(content);

  if (readsBody && !hasValidation) {
    const idx = content.search(/\brequest\.json\s*\(|\breq\.json\s*\(|\breq\.body\b/);
    const line = findLineNumber(content, idx);
    findings.push({
      severity: "high",
      ruleId: "SEC020_MISSING_ZOD_VALIDATION",
      file: relPath,
      line,
      message: "Mutating API handler reads request body without Zod/schema input validation.",
      snippet: extractSnippet(content, line),
    });
  }

  // Check authentication guard on non-public mutating endpoints
  if (!isPublicWebhookOrAuth) {
    const hasAuthCheck =
      /\b(?:requireApiUser|resolveRequestUser|getSession|verifySession|authenticate|authMiddleware|requireAuth|requireUser|verifyJwt|verifyToken|getUser|authorization)\b/i.test(
        content,
      ) || /!\s*user(?:\?\.id|\.id)?\b/.test(content) && /\b401\b/.test(content);
    if (!hasAuthCheck) {
      const idx = content.search(
        /\b(?:POST|PUT|PATCH|DELETE)\s*[:(]|\bexport\s+(?:async\s+)?function\s+(?:POST|PUT|PATCH|DELETE)\b|\b(?:app|router)\.(?:post|put|patch|delete)\s*\(/i,
      );
      const line = findLineNumber(content, idx);
      findings.push({
        severity: "high",
        ruleId: "SEC021_MISSING_MUTATION_AUTH",
        file: relPath,
        line,
        message: "Mutating API endpoint lacks authentication/session verification.",
        snippet: extractSnippet(content, line),
      });
    }
  }
}

/**
 * Validates generated project files (or a workspace directory root) for hardcoded secrets,
 * unsafe eval/exec sinks, SQL string interpolation, missing Zod input validation,
 * and missing auth guards on mutating API handlers.
 */
export function validateGeneratedProjectSecurity(
  filesOrRoot: string | ReadonlyArray<{ path: string; content: string }>,
  options?: { maxFiles?: number; includeMedium?: boolean },
): ProjectSecurityReport {
  const files: VirtualSourceFile[] =
    typeof filesOrRoot === "string"
      ? collectWorkspaceSourceFiles(filesOrRoot, options?.maxFiles ?? MAX_SCAN_FILES)
      : filesOrRoot.map((f) => ({
          path: f.path.replace(/\\/g, "/").replace(/^\.\//, ""),
          content: f.content,
        }));

  const findings: SecurityFinding[] = [];
  const includeMedium = options?.includeMedium !== false;

  for (const file of files) {
    const rel = file.path.replace(/\\/g, "/");
    if (isTestOrDocPath(rel) || isSecurityDefinitionFile(rel)) continue;

    const lines = file.content.split(/\r?\n/);

    // 1. Line-by-line secret and unsafe sink checks
    for (let idx = 0; idx < lines.length; idx += 1) {
      const lineText = lines[idx];
      const trimmed = lineText.trim();
      if (!trimmed || trimmed.startsWith("//") || trimmed.startsWith("*")) continue;

      for (const rule of LIVE_SECRET_RULES) {
        // Allow template placeholders in .env.example or explicit placeholder strings
        if (rel.endsWith(".env.example") && /example|placeholder|your[-_]|changeme/i.test(trimmed)) {
          continue;
        }
        if (rule.regex.test(lineText)) {
          if (/your[-_]|example|placeholder|dummy|xxx/i.test(lineText) && rule.ruleId === "SEC009_HARDCODED_SECRET_LITERAL") {
            continue;
          }
          findings.push({
            severity: rule.severity,
            ruleId: rule.ruleId,
            file: rel,
            line: idx + 1,
            message: rule.label,
            snippet: redactSecrets(trimmed).slice(0, 160),
          });
        }
      }

      if (/\.(?:[jt]sx?|mjs|cjs)$/i.test(rel)) {
        for (const sink of UNSAFE_SINK_RULES) {
          if (sink.regex.test(lineText)) {
            findings.push({
              severity: sink.severity,
              ruleId: sink.ruleId,
              file: rel,
              line: idx + 1,
              message: sink.message,
              snippet: redactSecrets(trimmed).slice(0, 160),
            });
          }
        }
      }
    }

    // 2. Multi-line SQL string interpolation check
    if (/\.(?:[jt]sx?|mjs|cjs)$/i.test(rel)) {
      const sqlMatch = SQL_INTERPOLATION_RE.exec(file.content);
      if (sqlMatch) {
        const line = findLineNumber(file.content, sqlMatch.index);
        findings.push({
          severity: "critical",
          ruleId: "SEC015_SQL_INTERPOLATION",
          file: rel,
          line,
          message: "Dynamic string interpolation in SQL query detected; use parameterized placeholders ($1, $2).",
          snippet: extractSnippet(file.content, line),
        });
      }
    }

    // 3. API handler Zod & Auth checks
    if (isApiHandlerFile(rel)) {
      analyzeApiHandlerContent(rel, file.content, findings);
    }

    // 4. Medium: dangerouslySetInnerHTML without sanitization hint
    if (includeMedium && /\.(?:tsx|jsx)$/i.test(rel)) {
      const dIdx = file.content.indexOf("dangerouslySetInnerHTML");
      if (dIdx !== -1 && !/DOMPurify|sanitize/i.test(file.content)) {
        const line = findLineNumber(file.content, dIdx);
        findings.push({
          severity: "medium",
          ruleId: "SEC025_DANGEROUS_INNER_HTML",
          file: rel,
          line,
          message: "dangerouslySetInnerHTML used without explicit HTML sanitization.",
          snippet: extractSnippet(file.content, line),
        });
      }
    }
  }

  const criticalCount = findings.filter((f) => f.severity === "critical").length;
  const highCount = findings.filter((f) => f.severity === "high").length;
  const mediumCount = findings.filter((f) => f.severity === "medium").length;
  const ok = criticalCount === 0 && highCount === 0;

  const summary = ok
    ? `Security guard passed across ${files.length} file(s) (${mediumCount} medium advisory finding(s)).`
    : `Security guard flagged ${criticalCount} critical, ${highCount} high, and ${mediumCount} medium finding(s) across ${files.length} file(s).`;

  return {
    ok,
    scannedFiles: files.length,
    criticalCount,
    highCount,
    mediumCount,
    findings: findings.slice(0, 100),
    summary,
  };
}
