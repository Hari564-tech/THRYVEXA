import { execFile } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { createFileRoute } from "@tanstack/react-router";
import { dbSource, getSql } from "@/lib/db";
import {
  configuredProvidersFromKeys,
  extractOpenRouterByokKey,
  type GatewayKeys,
} from "@/modules/model-gateway/executor.server";
import { OllamaProvider } from "@/modules/model-gateway/ollama.server";
import {
  PROVIDER_CATALOG,
  loadMergedGatewayKeys,
} from "@/modules/model-gateway/provider-vault.server";
import { requireApiUser } from "@/modules/security/auth-session.server";
import { redactSecrets } from "@/modules/security/redact";
import { getUserSettings } from "@/modules/settings/user-settings.server";
import { loadWorkspaceAgentsInstructions } from "@/modules/skills/agents-md.server";
import { getSkillRegistry } from "@/modules/skills/registry.server";
import {
  getActiveWorkspaceDisplayName,
  resolveActiveWorkspaceRoot,
} from "@/modules/workspace/workspace-root.server";

const execFileAsync = promisify(execFile);

async function userUsageTokens(userId: string): Promise<number> {
  try {
    const sql = await getSql();
    const rows = await sql.query<{ total: number | string }>(
      "select coalesce(sum(prompt_tokens + completion_tokens), 0) as total from ide_model_usage where user_id = $1",
      [userId],
    );
    return Number(rows[0]?.total) || 0;
  } catch {
    return 0;
  }
}

async function safeGit(args: string[], cwd = resolveActiveWorkspaceRoot()): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync("git", args, {
      cwd,
      timeout: 3000,
    });
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

function listRuleFiles(dirPath: string): string[] {
  try {
    return readdirSync(dirPath, { withFileTypes: true })
      .filter((d) => d.isFile() && d.name.endsWith(".md"))
      .map((d) => d.name);
  } catch {
    return [];
  }
}

function buildGatewayReadiness(options: {
  gatewayKeys: GatewayKeys;
  hasByok: boolean;
  ollamaReachable: boolean;
  ollamaModel: string;
  ollamaBaseUrl: string;
}) {
  const keys: GatewayKeys = {
    ...options.gatewayKeys,
    ...(options.hasByok && !options.gatewayKeys.openrouterKey
      ? { openrouterKey: "session_byok" }
      : {}),
  };
  const configuredSet = configuredProvidersFromKeys(keys);
  const cloudConfigured = PROVIDER_CATALOG.filter(
    (entry) => entry.id !== "ollama" && configuredSet.has(entry.id),
  );
  const ollamaReady = Boolean(options.ollamaReachable && options.ollamaModel.trim());
  const firstCloud = cloudConfigured[0] ?? null;
  const activeProvider = firstCloud?.id ?? (ollamaReady ? "ollama" : "none");
  const activeModel = firstCloud
    ? firstCloud.defaultModelId
    : ollamaReady
      ? `ollama/${options.ollamaModel.trim()}`
      : null;

  const providers = PROVIDER_CATALOG.map((entry) => {
    if (entry.id === "ollama") {
      return {
        id: entry.id,
        label: entry.label,
        configured: Boolean(options.ollamaModel.trim() || options.ollamaReachable),
        active: activeProvider === "ollama",
        status: ollamaReady
          ? "connected"
          : options.ollamaReachable
            ? "configured"
            : "unavailable",
        required: false,
        note: ollamaReady
          ? `Connected to ${options.ollamaBaseUrl} (${options.ollamaModel}).`
          : options.ollamaReachable
            ? "Ollama is reachable — pull or select a model in Models & Ollama."
            : `Local Ollama not detected on ${options.ollamaBaseUrl}.`,
      };
    }

    const configured = configuredSet.has(entry.id);
    return {
      id: entry.id,
      label: entry.label,
      configured,
      active: activeProvider === entry.id,
      status: configured ? "configured" : "not_configured",
      required: false,
      note: configured ? `${entry.label} configured.` : entry.keyHint,
    };
  });

  const aiReady = cloudConfigured.length > 0 || ollamaReady;
  return {
    ai: aiReady,
    provider: activeProvider,
    model: activeModel,
    cloud: cloudConfigured.length > 0 ? "ready" : ollamaReady ? "ollama" : "unconfigured",
    note:
      cloudConfigured.length > 0
        ? `Model gateway ready via ${activeProvider} (${cloudConfigured.length} cloud provider${cloudConfigured.length === 1 ? "" : "s"} configured).`
        : ollamaReady
          ? `Local Ollama ready (${options.ollamaModel}).`
          : "No AI provider connected. Configure a cloud API key or local Ollama in Model Providers.",
    providers,
  };
}

export const Route = createFileRoute("/api/ide-status")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const root = resolveActiveWorkspaceRoot();
        const user = await requireApiUser(request).catch(() => null);
        const hasByok = Boolean(extractOpenRouterByokKey(request));
        const registry = getSkillRegistry({ workspaceRoot: root });
        const agentsMd = loadWorkspaceAgentsInstructions(root);

        if (!user) {
          const publicSkills = await registry.listSkills().catch(() => []);
          const gateway = buildGatewayReadiness({
            gatewayKeys: {
              openrouterKey: process.env.OPENROUTER_API_KEY,
              groqKey: process.env.GROQ_API_KEY,
              geminiKey: process.env.GEMINI_API_KEY,
              openaiKey: process.env.OPENAI_API_KEY,
              anthropicKey: process.env.ANTHROPIC_API_KEY,
            },
            hasByok,
            ollamaReachable: false,
            ollamaModel: "",
            ollamaBaseUrl: process.env.OLLAMA_BASE_URL?.trim() || "http://127.0.0.1:11434",
          });

          return Response.json({
            ok: true,
            workspaceName: "THRYVEXA",
            database: dbSource,
            tokens: 0,
            llm: {
              ai: gateway.ai,
              provider: gateway.provider,
              model: gateway.model,
              cloud: gateway.cloud,
              note: gateway.note,
              providers: [],
            },
            skills: {
              total: publicSkills.length,
              enabled: publicSkills.filter((s) => s.enabled).length,
              items: publicSkills.map((s) => ({
                slug: s.slug,
                name: s.name,
                category: s.category,
                sourceType: s.sourceType,
                enabled: s.enabled,
                version: s.version,
              })),
              agentsMd: {
                loaded: agentsMd.files.length > 0,
                files: agentsMd.files,
                buildCommandsCount: agentsMd.buildCommands.length,
                conventionsCount: agentsMd.conventions.length,
                prohibitedCount: agentsMd.prohibitedActions.length,
              },
              agentRules: listRuleFiles(join(root, ".agents", "rules")),
              grokSkills: [],
            },
            session: { authenticated: false, id: null, email: null, name: null },
          });
        }

        const sql = await getSql();
        const userSettings = await getUserSettings(user, sql).catch(() => null);
        const gatewayKeys = await loadMergedGatewayKeys(sql, user.id, request, userSettings).catch(
          () => ({}) as GatewayKeys,
        );
        const ollamaBaseUrl = userSettings?.preferences?.ollamaBaseUrl?.trim() || "http://127.0.0.1:11434";
        const ollamaModel = userSettings?.preferences?.ollamaDefaultModel?.trim() || "";
        const ollamaStatus = await new OllamaProvider({ baseUrl: ollamaBaseUrl, timeoutMs: 1200 })
          .testConnection()
          .catch(() => ({ ok: false }));

        const [branch, headSha, dirtyRaw, tokens, registeredSkills] = await Promise.all([
          safeGit(["rev-parse", "--abbrev-ref", "HEAD"], root),
          safeGit(["rev-parse", "--short", "HEAD"], root),
          safeGit(["status", "--porcelain"], root),
          userUsageTokens(user.id),
          registry.listSkills({ userId: user.id, sqlOverride: sql }).catch(() => []),
        ]);

        const gateway = buildGatewayReadiness({
          gatewayKeys,
          hasByok,
          ollamaReachable: ollamaStatus.ok,
          ollamaModel,
          ollamaBaseUrl,
        });

        const agentRules = listRuleFiles(join(root, ".agents", "rules"));
        const changedFiles = dirtyRaw
          ? redactSecrets(dirtyRaw)
              .split(/\r?\n/)
              .filter(Boolean)
              .slice(0, 40)
          : [];

        return Response.json({
          ok: true,
          workspaceName: `THRYVEXA · ${getActiveWorkspaceDisplayName(root)}`,
          workspaceRoot: root,
          branch: branch ?? "uninitialized",
          headSha: headSha ?? "none",
          dirtyCount: changedFiles.length,
          changedFiles,
          database: dbSource,
          hasSupabaseSql: existsSync(join(root, "supabase", "migrations", "0001_nexus_core.sql")),
          hasDockerEnv: existsSync("/.dockerenv"),
          tokens,
          llm: gateway,
          session: { authenticated: true, id: user.id, email: user.email, name: user.name ?? null },
          skills: {
            total: registeredSkills.length,
            enabled: registeredSkills.filter((s) => s.enabled).length,
            items: registeredSkills.map((s) => ({
              slug: s.slug,
              name: s.name,
              category: s.category,
              sourceType: s.sourceType,
              enabled: s.enabled,
              version: s.version,
            })),
            stats: registry.getStats(),
            agentsMd: {
              loaded: agentsMd.files.length > 0,
              files: agentsMd.files,
              buildCommandsCount: agentsMd.buildCommands.length,
              conventionsCount: agentsMd.conventions.length,
              prohibitedCount: agentsMd.prohibitedActions.length,
              loadedAt: agentsMd.loadedAt,
            },
            agentRules,
            grokSkills: [],
          },
        });
      },
    },
  },
});
