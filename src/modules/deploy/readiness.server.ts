import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { validateBrowserQaTarget } from "../browser-tools/qa.server.ts";
import { redactSecrets } from "../security/redact.ts";

export interface DeploymentCheckItem {
  id: string;
  label: string;
  status: "pass" | "warn" | "fail";
  detail: string;
}

export interface DeploymentReadinessReport {
  ok: boolean;
  readyScore: number;
  tier: "zero-budget-compatible";
  checks: DeploymentCheckItem[];
  secretFindings: string[];
  rollbackChecklist: string[];
  wranglerConfigured: boolean;
  supabaseRlsReady: boolean;
  buildArtifactsReady: boolean;
}

const LIVE_KEY_PATTERNS: RegExp[] = [
  /\bsk-or-v1-[A-Za-z0-9]{16,}\b/,
  /\bsk-ant-[A-Za-z0-9_-]{16,}\b/,
  /\bgsk_[A-Za-z0-9_-]{20,}\b/,
  /\bAIza[0-9A-Za-z_-]{20,}\b/,
  /\bAQ\.[A-Za-z0-9_-]{20,}\b/,
  /\b(?:ghp|gho|ghu|ghs)_[A-Za-z0-9]{20,}\b/,
];

function walkSourceFiles(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === ".git" || entry === ".vercel") continue;
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      walkSourceFiles(full, out);
    } else if (st.isFile() && /\.(?:ts|tsx|js|mjs|sql|toml|json)$/i.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

export function scanWorkspaceForLeakedSecrets(workspaceRoot: string): string[] {
  const findings: string[] = [];
  const srcRoot = join(workspaceRoot, "src");
  const files = walkSourceFiles(srcRoot);
  for (const file of ["wrangler.toml", ".env.example"]) {
    const p = join(workspaceRoot, file);
    if (existsSync(p)) files.push(p);
  }

  for (const file of files) {
    const rel = relative(workspaceRoot, file).replace(/\\/g, "/");
    if (rel.endsWith(".test.ts") || rel === "src/modules/security/redact.ts") continue;
    if (statSync(file).size > 512 * 1024) continue;
    const text = readFileSync(file, "utf8");
    for (const pattern of LIVE_KEY_PATTERNS) {
      if (pattern.test(text)) {
        findings.push(rel);
        break;
      }
    }
  }
  return findings;
}

export function evaluateDeploymentReadiness(workspaceRoot: string): DeploymentReadinessReport {
  const checks: DeploymentCheckItem[] = [];

  // 1. Build artifact verification
  const nitroJson = join(workspaceRoot, ".vercel", "output", "nitro.json");
  const staticDir = join(workspaceRoot, ".vercel", "output", "static");
  const buildArtifactsReady = existsSync(nitroJson) && existsSync(staticDir);
  checks.push({
    id: "build-output",
    label: "Production Nitro & Client Bundle",
    status: buildArtifactsReady ? "pass" : "warn",
    detail: buildArtifactsReady
      ? "Verified .vercel/output/nitro.json and .vercel/output/static assets ready."
      : "Production bundle missing. Run `npm run build` before deploying.",
  });

  // 2. Cloudflare Free wrangler.toml check
  const wranglerPath = join(workspaceRoot, "wrangler.toml");
  let wranglerConfigured = false;
  if (existsSync(wranglerPath)) {
    const toml = readFileSync(wranglerPath, "utf8");
    const hasName = /name\s*=\s*"[^"]+"/.test(toml);
    const hasCompat = /nodejs_compat/.test(toml);
    const hasOut = /pages_build_output_dir/.test(toml);
    wranglerConfigured = hasName && hasCompat && hasOut;
    checks.push({
      id: "cloudflare-wrangler",
      label: "Cloudflare Pages Free Config (wrangler.toml)",
      status: wranglerConfigured ? "pass" : "warn",
      detail: wranglerConfigured
        ? "wrangler.toml configures nodejs_compat & pages_build_output_dir on Cloudflare Free tier."
        : "wrangler.toml is incomplete (missing name, nodejs_compat, or pages_build_output_dir).",
    });
  } else {
    checks.push({
      id: "cloudflare-wrangler",
      label: "Cloudflare Pages Free Config (wrangler.toml)",
      status: "fail",
      detail: "wrangler.toml not found in workspace root.",
    });
  }

  // 3. Supabase Free RLS + Local PGLite parity
  const supaSqlPath = join(workspaceRoot, "supabase", "migrations", "0001_nexus_core.sql");
  const hasCoreMigrations =
    existsSync(join(workspaceRoot, "migrations", "0001_auth.sql")) &&
    existsSync(join(workspaceRoot, "migrations", "0002_workspace.sql")) &&
    existsSync(join(workspaceRoot, "migrations", "0003_nexus_ide.sql"));
  let supabaseRlsReady = false;
  if (existsSync(supaSqlPath)) {
    const sqlText = readFileSync(supaSqlPath, "utf8").toLowerCase();
    const hasRls =
      sqlText.includes("enable row level security") &&
      sqlText.includes("auth.uid()") &&
      sqlText.includes("can_access_project");
    supabaseRlsReady = hasRls && hasCoreMigrations;
  }
  checks.push({
    id: "supabase-rls",
    label: "Supabase PostgreSQL RLS & PGLite Migrations",
    status: supabaseRlsReady ? "pass" : "fail",
    detail: supabaseRlsReady
      ? "Local 0001–0003 migrations and Supabase RLS policies (auth.uid() + can_access_project) verified."
      : "Missing Supabase RLS migration or core 0001–0003 migration files.",
  });

  // 4. .env.example parity
  const envExamplePath = join(workspaceRoot, ".env.example");
  let envOk = false;
  if (existsSync(envExamplePath)) {
    const envText = readFileSync(envExamplePath, "utf8");
    const requiredVars = ["OPENROUTER_API_KEY", "DATABASE_URL", "BETTER_AUTH_SECRET", "BETTER_AUTH_URL"];
    const hasKeys = requiredVars.every((k) => envText.includes(`${k}=`));
    const hasEmptyValues = requiredVars.every((k) => new RegExp(`^${k}=\\s*$`, "m").test(envText));
    envOk = hasKeys && hasEmptyValues;
  }
  checks.push({
    id: "env-parity",
    label: ".env.example Template & Zero Plaintext Keys",
    status: envOk ? "pass" : "warn",
    detail: envOk
      ? ".env.example declares required deployment variables with zero committed secrets."
      : ".env.example missing required deployment variables or contains non-empty template values.",
  });

  // 5. Static source secret scan
  const secretFindings = scanWorkspaceForLeakedSecrets(workspaceRoot);
  checks.push({
    id: "secret-scan",
    label: "Source Secret & Credential Leak Scan",
    status: secretFindings.length === 0 ? "pass" : "fail",
    detail:
      secretFindings.length === 0
        ? "0 live OpenRouter, Groq, Google, Anthropic, or GitHub tokens detected in src/ or deploy configs."
        : `Exposed key pattern found in: ${secretFindings.join(", ")}`,
  });

  const passedCount = checks.filter((c) => c.status === "pass").length;
  const hasFailures = checks.some((c) => c.status === "fail");
  const readyScore = Math.round((passedCount / checks.length) * 100);

  return {
    ok: !hasFailures && secretFindings.length === 0,
    readyScore,
    tier: "zero-budget-compatible",
    checks,
    secretFindings,
    rollbackChecklist: [
      "Cloudflare Pages -> Deployments -> Rollback to prior immutable deployment snapshot.",
      "Local code rollback -> Bottom/Right IDE Changesets panel -> Revert file ChangeSet.",
      "Revoke compromised session keys immediately in OpenRouter BYOK / Cloudflare Secrets UI.",
    ],
    wranglerConfigured,
    supabaseRlsReady,
    buildArtifactsReady,
  };
}

export async function probeDeploymentHealth(targetUrl: string): Promise<{
  ok: boolean;
  status: number;
  latencyMs: number;
  url: string;
  health?: Record<string, unknown>;
  error?: string;
}> {
  const validated = await validateBrowserQaTarget({ url: targetUrl });
  if (validated.mode !== "url") {
    throw new Error("Health probe requires a valid HTTP/HTTPS endpoint.");
  }
  const probeUrl = new URL("/api/health", validated.url).toString();
  const started = Date.now();
  const res = await fetch(probeUrl, {
    method: "GET",
    redirect: "manual",
    signal: AbortSignal.timeout(8000),
  });
  const latencyMs = Date.now() - started;
  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      latencyMs,
      url: probeUrl,
      error: `Health endpoint returned HTTP ${res.status}`,
    };
  }
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return {
    ok: Boolean(data.ok ?? true),
    status: res.status,
    latencyMs,
    url: probeUrl,
    health: JSON.parse(redactSecrets(JSON.stringify(data))) as Record<string, unknown>,
  };
}
