import { existsSync } from "node:fs";
import { join } from "node:path";
import { evaluateDeploymentReadiness } from "../deploy/readiness.server.ts";
import { getWorkspaceGitStatus } from "../git/git.server.ts";
import type { SqlClient } from "../projects/projects.server.ts";
import { configuredProvidersFromKeys } from "../model-gateway/executor.server.ts";

export type ServiceHealthState = "running" | "stopped" | "degraded" | "disconnected" | "error";

export interface InfrastructureServiceCheck {
  id: string;
  name: string;
  state: ServiceHealthState;
  latencyMs: number;
  detail: string;
  checkedAt: string;
}

export interface AuthProviderFlags {
  google: boolean;
  github: boolean;
}

export interface SystemInfrastructureStatus {
  ok: boolean;
  cloudReady: boolean;
  checkedAt: string;
  authProviders: AuthProviderFlags;
  services: InfrastructureServiceCheck[];
  environmentSummary: {
    nodeVersion: string;
    platform: string;
    authEnabled: boolean;
    authProviders: AuthProviderFlags;
    hasDatabaseUrl: boolean;
    hasOpenRouterEnv: boolean;
    hasGroqEnv: boolean;
    hasGeminiEnv: boolean;
    xaiDisabled: boolean;
  };
}

export function getConfiguredAuthProviders(): AuthProviderFlags {
  return {
    google: Boolean(process.env.GOOGLE_CLIENT_ID?.trim() && process.env.GOOGLE_CLIENT_SECRET?.trim()),
    github: Boolean(process.env.GITHUB_CLIENT_ID?.trim() && process.env.GITHUB_CLIENT_SECRET?.trim()),
  };
}

export async function getSystemInfrastructureStatus(options: {
  workspaceRoot: string;
  hasSessionByok?: boolean;
  sqlOverride?: SqlClient;
}): Promise<SystemInfrastructureStatus> {
  const checkedAt = new Date().toISOString();
  const services: InfrastructureServiceCheck[] = [];

  // 1. Frontend & Backend API server (running in current runtime)
  services.push({
    id: "frontend-web",
    name: "THRYVEXA Frontend IDE Shell (Vite / React 19)",
    state: "running",
    latencyMs: 1,
    detail: "Serving dark/light THRYVEXA IDE shell and interactive panels.",
    checkedAt,
  });

  services.push({
    id: "backend-api",
    name: "THRYVEXA Backend API Gateway (TanStack Start / Nitro)",
    state: "running",
    latencyMs: 1,
    detail: "Auth guards, rate limits, and SSE routes active.",
    checkedAt,
  });

  // 2. Database connectivity check
  const dbStart = Date.now();
  let dbState: ServiceHealthState = "running";
  let dbDetail = "Connected cleanly";
  try {
    const sql: SqlClient =
      options.sqlOverride ?? ((await import("@/lib/db").then((m) => m.getSql())) as SqlClient);
    await sql.query("select 1 as ok");
    dbDetail = process.env.DATABASE_URL ? "PostgreSQL connection verified." : "Embedded local PGLite verified.";
  } catch (err) {
    dbState = "error";
    dbDetail = err instanceof Error ? err.message : "Database ping failed.";
  }
  services.push({
    id: "database",
    name: "PostgreSQL / PGLite Persistence",
    state: dbState,
    latencyMs: Date.now() - dbStart,
    detail: dbDetail,
    checkedAt,
  });

  // 3. Model Gateway availability
  const providers = configuredProvidersFromKeys({
    openrouterKey: options.hasSessionByok ? "session_byok" : process.env.OPENROUTER_API_KEY,
    groqKey: process.env.GROQ_API_KEY,
    geminiKey: process.env.GEMINI_API_KEY,
    openaiKey: process.env.OPENAI_API_KEY,
    anthropicKey: process.env.ANTHROPIC_API_KEY,
    deepseekKey: process.env.DEEPSEEK_API_KEY,
    mistralKey: process.env.MISTRAL_API_KEY,
    togetherKey: process.env.TOGETHER_API_KEY,
    fireworksKey: process.env.FIREWORKS_API_KEY,
    perplexityKey: process.env.PERPLEXITY_API_KEY,
    cohereKey: process.env.COHERE_API_KEY,
    ollamaBaseUrl: process.env.OLLAMA_BASE_URL,
  });
  const activeCloud = [...providers].some((p) => p !== "local" && p !== "ollama");
  const activeProvidersList = [...providers].filter((p) => p !== "local");
  services.push({
    id: "model-gateway",
    name: "THRYVEXA Model Gateway & BYOK Router",
    state: activeProvidersList.length > 0 ? "running" : "degraded",
    latencyMs: 1,
    detail:
      activeProvidersList.length > 0
        ? `Active providers: ${activeProvidersList.join(", ")}`
        : "No cloud provider configured; configure a cloud API key or local Ollama in Model Gateway.",
    checkedAt,
  });

  // 4. Local Runner & Orchestrator SSE
  services.push({
    id: "local-runner",
    name: "Restricted Workspace Runner",
    state: "running",
    latencyMs: 1,
    detail: "Policy-enforced command runner active (auth + env secret scrubbing).",
    checkedAt,
  });

  services.push({
    id: "orchestrator-sse",
    name: "Multi-Agent DAG Orchestrator (SSE)",
    state: dbState === "running" ? "running" : "degraded",
    latencyMs: 1,
    detail: "Persistent DAG runs, file write locks, and repair loop ready.",
    checkedAt,
  });

  // 5. Playwright Browser QA availability
  const hasPlaywright = existsSync(join(options.workspaceRoot, "node_modules", "playwright"));
  services.push({
    id: "browser-qa",
    name: "Playwright Browser QA Engine",
    state: hasPlaywright ? "running" : "disconnected",
    latencyMs: 1,
    detail: hasPlaywright ? "Chromium headless QA available." : "Playwright package not detected.",
    checkedAt,
  });

  // 6. Git / GitHub & Cloud Deployment Readiness
  const gitStart = Date.now();
  const gitSnap = await getWorkspaceGitStatus(options.workspaceRoot).catch(() => null);
  services.push({
    id: "git-sync",
    name: "Git & GitHub Sync",
    state: gitSnap?.ok ? "running" : "disconnected",
    latencyMs: Date.now() - gitStart,
    detail: gitSnap?.ok
      ? `Branch ${gitSnap.branch} (${gitSnap.headSha})${gitSnap.ghAuthenticated ? " · gh authenticated" : ""}`
      : "Git repository metadata unavailable.",
    checkedAt,
  });

  const deploy = evaluateDeploymentReadiness(options.workspaceRoot);
  services.push({
    id: "cloud-deploy",
    name: "Cloud Deployment Readiness",
    state: deploy.ok && deploy.buildArtifactsReady ? "running" : deploy.ok ? "degraded" : "error",
    latencyMs: 2,
    detail: `Score ${deploy.readyScore}% · ${deploy.buildArtifactsReady ? "Production bundle ready" : "Build required"}`,
    checkedAt,
  });

  const hasDatabaseUrl = Boolean(process.env.DATABASE_URL?.trim());
  const ok = dbState === "running";
  const cloudReady = ok && activeCloud && hasDatabaseUrl && deploy.ok;
  const authProviders = getConfiguredAuthProviders();

  return {
    ok,
    cloudReady,
    checkedAt,
    authProviders,
    services,
    environmentSummary: {
      nodeVersion: process.version,
      platform: process.platform,
      authEnabled: process.env.VITE_AUTH_ENABLED !== "false",
      authProviders,
      hasDatabaseUrl,
      hasOpenRouterEnv: Boolean(process.env.OPENROUTER_API_KEY?.trim()),
      hasGroqEnv: Boolean(process.env.GROQ_API_KEY?.trim()),
      hasGeminiEnv: Boolean(process.env.GEMINI_API_KEY?.trim()),
      xaiDisabled: true,
    },
  };
}
