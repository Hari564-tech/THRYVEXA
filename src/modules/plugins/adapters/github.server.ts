import { z } from "zod";
import { redactSecrets, redactUnknown } from "../../security/redact.ts";
import {
  resolvePluginApiBaseUrl,
  validatePluginUrl,
  type PluginToolSpec,
  type ThryvexaPluginAdapter,
} from "../sdk.ts";

const DEFAULT_GITHUB_API_BASE = "https://api.github.com";

function isLoopbackUrl(raw: string): boolean {
  try {
    const h = new URL(raw).hostname.replace(/^\[(.*)\]$/, "$1").toLowerCase();
    return h === "localhost" || h === "127.0.0.1" || h === "::1";
  } catch {
    return false;
  }
}

function resolveGitHubToken(ctx: { credentials: Record<string, unknown> }): string {
  return String(ctx.credentials.token ?? ctx.credentials.accessToken ?? ctx.credentials.apiKey ?? "").trim();
}

function buildGitHubHeaders(token: string, hasBody = false): Record<string, string> {
  return {
    Accept: "application/vnd.github+json",
    "User-Agent": "THRYVEXA-Desktop/1.0",
    "X-GitHub-Api-Version": "2022-11-28",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(hasBody ? { "Content-Type": "application/json" } : {}),
  };
}

const ListReposInputSchema = z.object({
  perPage: z.number().int().min(1).max(100).optional().default(20),
  sort: z.enum(["created", "updated", "pushed", "full_name"]).optional().default("updated"),
  apiBaseUrl: z.string().trim().max(360).optional(),
  allowLocalhost: z.boolean().optional(),
});

const GetFileInputSchema = z.object({
  owner: z.string().trim().min(1).max(120),
  repo: z.string().trim().min(1).max(120),
  path: z.string().trim().min(1).max(500),
  ref: z.string().trim().max(120).optional(),
  apiBaseUrl: z.string().trim().max(360).optional(),
  allowLocalhost: z.boolean().optional(),
});

const ListIssuesInputSchema = z.object({
  owner: z.string().trim().min(1).max(120),
  repo: z.string().trim().min(1).max(120),
  state: z.enum(["open", "closed", "all"]).optional().default("open"),
  perPage: z.number().int().min(1).max(100).optional().default(20),
  apiBaseUrl: z.string().trim().max(360).optional(),
  allowLocalhost: z.boolean().optional(),
});

const CreateIssueInputSchema = z.object({
  owner: z.string().trim().min(1).max(120),
  repo: z.string().trim().min(1).max(120),
  title: z.string().trim().min(1).max(300),
  body: z.string().max(65_000).optional(),
  labels: z.array(z.string().trim().min(1).max(60)).max(20).optional(),
  apiBaseUrl: z.string().trim().max(360).optional(),
  allowLocalhost: z.boolean().optional(),
});

const CreatePullRequestInputSchema = z.object({
  owner: z.string().trim().min(1).max(120),
  repo: z.string().trim().min(1).max(120),
  title: z.string().trim().min(1).max(300),
  head: z.string().trim().min(1).max(200),
  base: z.string().trim().min(1).max(200),
  body: z.string().max(65_000).optional(),
  draft: z.boolean().optional().default(false),
  apiBaseUrl: z.string().trim().max(360).optional(),
  allowLocalhost: z.boolean().optional(),
});

const TriggerWorkflowInputSchema = z.object({
  owner: z.string().trim().min(1).max(120),
  repo: z.string().trim().min(1).max(120),
  workflowId: z.string().trim().min(1).max(200),
  ref: z.string().trim().min(1).max(200).default("main"),
  inputs: z.record(z.string(), z.string()).optional(),
  apiBaseUrl: z.string().trim().max(360).optional(),
  allowLocalhost: z.boolean().optional(),
});

async function resolveSafeGitHubBase(
  inputBase: string | undefined,
  allowLocalhost: boolean | undefined,
  ctxConfig: Record<string, unknown>,
): Promise<string> {
  const base = resolvePluginApiBaseUrl(inputBase, ctxConfig, DEFAULT_GITHUB_API_BASE);
  return validatePluginUrl(base, {
    allowLocalhost: allowLocalhost ?? (ctxConfig.allowLocalhost as boolean | undefined) ?? isLoopbackUrl(base),
  });
}

const listReposTool: PluginToolSpec<typeof ListReposInputSchema> = {
  name: "list_repos",
  qualifiedName: "github.list_repos",
  description: "List GitHub repositories accessible to the authenticated token.",
  inputSchema: ListReposInputSchema,
  authorityLevel: 2,
  requiresApproval: false,
  execute: async (input, ctx) => {
    const token = resolveGitHubToken(ctx);
    if (!token) {
      return { ok: false, summary: "GitHub Personal Access Token is required.", error: "Missing GitHub token." };
    }
    const safeBase = await resolveSafeGitHubBase(input.apiBaseUrl, input.allowLocalhost, ctx.config);
    ctx.log(`Listing GitHub repositories from ${safeBase}/user/repos`);
    const res = await ctx.fetchImpl(
      `${safeBase}/user/repos?per_page=${input.perPage}&sort=${encodeURIComponent(input.sort)}`,
      { headers: buildGitHubHeaders(token), signal: ctx.signal },
    );
    const data = (await res.json().catch(() => ({}))) as unknown;
    if (!res.ok) {
      const msg = (data as { message?: string })?.message || `GitHub API returned HTTP ${res.status}.`;
      return { ok: false, summary: redactSecrets(msg), error: redactSecrets(msg) };
    }
    const repos = Array.isArray(data) ? data : [];
    return {
      ok: true,
      summary: `Loaded ${repos.length} GitHub repository/repositories.`,
      data: redactUnknown({ repos }),
    };
  },
};

const getFileTool: PluginToolSpec<typeof GetFileInputSchema> = {
  name: "get_file",
  qualifiedName: "github.get_file",
  description: "Read a file from a GitHub repository via the Contents API.",
  inputSchema: GetFileInputSchema,
  authorityLevel: 2,
  requiresApproval: false,
  execute: async (input, ctx) => {
    const token = resolveGitHubToken(ctx);
    if (!token) {
      return { ok: false, summary: "GitHub Personal Access Token is required.", error: "Missing GitHub token." };
    }
    const safeBase = await resolveSafeGitHubBase(input.apiBaseUrl, input.allowLocalhost, ctx.config);
    const cleanPath = input.path
      .split("/")
      .map((s) => encodeURIComponent(s))
      .join("/");
    const refQuery = input.ref ? `?ref=${encodeURIComponent(input.ref)}` : "";
    ctx.log(`Fetching GitHub file ${input.owner}/${input.repo}/${input.path}`);
    const res = await ctx.fetchImpl(
      `${safeBase}/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/contents/${cleanPath}${refQuery}`,
      { headers: buildGitHubHeaders(token), signal: ctx.signal },
    );
    const data = (await res.json().catch(() => ({}))) as {
      name?: string;
      path?: string;
      sha?: string;
      size?: number;
      encoding?: string;
      content?: string;
      message?: string;
    };
    if (!res.ok) {
      const err = redactSecrets(data.message || `GitHub get_file returned HTTP ${res.status}.`);
      return { ok: false, summary: err, error: err };
    }
    const decodedText =
      data.encoding === "base64" && typeof data.content === "string"
        ? Buffer.from(data.content.replace(/\s+/g, ""), "base64").toString("utf8")
        : data.content;

    return {
      ok: true,
      summary: `Loaded ${data.path ?? input.path} (${data.size ?? 0} bytes).`,
      data: redactUnknown({
        ...data,
        decodedText,
      }),
    };
  },
};

const listIssuesTool: PluginToolSpec<typeof ListIssuesInputSchema> = {
  name: "list_issues",
  qualifiedName: "github.list_issues",
  description: "List issues for a GitHub repository.",
  inputSchema: ListIssuesInputSchema,
  authorityLevel: 2,
  requiresApproval: false,
  execute: async (input, ctx) => {
    const token = resolveGitHubToken(ctx);
    if (!token) {
      return { ok: false, summary: "GitHub Personal Access Token is required.", error: "Missing GitHub token." };
    }
    const safeBase = await resolveSafeGitHubBase(input.apiBaseUrl, input.allowLocalhost, ctx.config);
    ctx.log(`Listing issues for ${input.owner}/${input.repo} (${input.state})`);
    const res = await ctx.fetchImpl(
      `${safeBase}/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/issues?state=${encodeURIComponent(input.state)}&per_page=${input.perPage}`,
      { headers: buildGitHubHeaders(token), signal: ctx.signal },
    );
    const data = (await res.json().catch(() => ({}))) as unknown;
    if (!res.ok) {
      const msg = (data as { message?: string })?.message || `GitHub list_issues returned HTTP ${res.status}.`;
      return { ok: false, summary: redactSecrets(msg), error: redactSecrets(msg) };
    }
    const issues = Array.isArray(data) ? data : [];
    return {
      ok: true,
      summary: `Loaded ${issues.length} issue(s) from ${input.owner}/${input.repo}.`,
      data: redactUnknown({ issues }),
    };
  },
};

const createIssueTool: PluginToolSpec<typeof CreateIssueInputSchema> = {
  name: "create_issue",
  qualifiedName: "github.create_issue",
  description: "Create a new GitHub issue in a repository.",
  inputSchema: CreateIssueInputSchema,
  authorityLevel: 4,
  requiresApproval: true,
  execute: async (input, ctx) => {
    const token = resolveGitHubToken(ctx);
    if (!token) {
      return { ok: false, summary: "GitHub Personal Access Token is required.", error: "Missing GitHub token." };
    }
    const safeBase = await resolveSafeGitHubBase(input.apiBaseUrl, input.allowLocalhost, ctx.config);
    ctx.log(`Creating GitHub issue in ${input.owner}/${input.repo}: ${input.title}`);
    const res = await ctx.fetchImpl(
      `${safeBase}/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/issues`,
      {
        method: "POST",
        headers: buildGitHubHeaders(token, true),
        body: JSON.stringify({
          title: input.title,
          ...(input.body !== undefined ? { body: input.body } : {}),
          ...(input.labels?.length ? { labels: input.labels } : {}),
        }),
        signal: ctx.signal,
      },
    );
    const data = (await res.json().catch(() => ({}))) as {
      number?: number;
      html_url?: string;
      message?: string;
    };
    if (!res.ok) {
      const err = redactSecrets(data.message || `GitHub create_issue returned HTTP ${res.status}.`);
      return { ok: false, summary: err, error: err };
    }
    return {
      ok: true,
      summary: `Created issue #${data.number ?? "?"} in ${input.owner}/${input.repo}.`,
      data: redactUnknown(data),
    };
  },
};

const createPullRequestTool: PluginToolSpec<typeof CreatePullRequestInputSchema> = {
  name: "create_pull_request",
  qualifiedName: "github.create_pull_request",
  description: "Open a GitHub Pull Request between head and base branches.",
  inputSchema: CreatePullRequestInputSchema,
  authorityLevel: 4,
  requiresApproval: true,
  execute: async (input, ctx) => {
    const token = resolveGitHubToken(ctx);
    if (!token) {
      return { ok: false, summary: "GitHub Personal Access Token is required.", error: "Missing GitHub token." };
    }
    const safeBase = await resolveSafeGitHubBase(input.apiBaseUrl, input.allowLocalhost, ctx.config);
    ctx.log(`Creating GitHub PR in ${input.owner}/${input.repo}: ${input.head} -> ${input.base}`);
    const res = await ctx.fetchImpl(
      `${safeBase}/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/pulls`,
      {
        method: "POST",
        headers: buildGitHubHeaders(token, true),
        body: JSON.stringify({
          title: input.title,
          head: input.head,
          base: input.base,
          ...(input.body !== undefined ? { body: input.body } : {}),
          draft: Boolean(input.draft),
        }),
        signal: ctx.signal,
      },
    );
    const data = (await res.json().catch(() => ({}))) as {
      number?: number;
      html_url?: string;
      message?: string;
    };
    if (!res.ok) {
      const err = redactSecrets(data.message || `GitHub create_pull_request returned HTTP ${res.status}.`);
      return { ok: false, summary: err, error: err };
    }
    return {
      ok: true,
      summary: `Created pull request #${data.number ?? "?"} in ${input.owner}/${input.repo}.`,
      data: redactUnknown(data),
    };
  },
};

const triggerWorkflowTool: PluginToolSpec<typeof TriggerWorkflowInputSchema> = {
  name: "trigger_workflow",
  qualifiedName: "github.trigger_workflow",
  description: "Dispatch a GitHub Actions workflow run via workflow_dispatch.",
  inputSchema: TriggerWorkflowInputSchema,
  authorityLevel: 4,
  requiresApproval: true,
  execute: async (input, ctx) => {
    const token = resolveGitHubToken(ctx);
    if (!token) {
      return { ok: false, summary: "GitHub Personal Access Token is required.", error: "Missing GitHub token." };
    }
    const safeBase = await resolveSafeGitHubBase(input.apiBaseUrl, input.allowLocalhost, ctx.config);
    ctx.log(`Dispatching workflow ${input.workflowId} on ${input.owner}/${input.repo}@${input.ref}`);
    const res = await ctx.fetchImpl(
      `${safeBase}/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/actions/workflows/${encodeURIComponent(input.workflowId)}/dispatches`,
      {
        method: "POST",
        headers: buildGitHubHeaders(token, true),
        body: JSON.stringify({
          ref: input.ref,
          ...(input.inputs ? { inputs: input.inputs } : {}),
        }),
        signal: ctx.signal,
      },
    );
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { message?: string };
      const err = redactSecrets(data.message || `GitHub workflow dispatch returned HTTP ${res.status}.`);
      return { ok: false, summary: err, error: err };
    }
    return {
      ok: true,
      summary: `Dispatched GitHub workflow ${input.workflowId} on ${input.owner}/${input.repo}@${input.ref}.`,
      data: { status: res.status, owner: input.owner, repo: input.repo, workflowId: input.workflowId, ref: input.ref },
    };
  },
};

export const githubPluginAdapter: ThryvexaPluginAdapter = {
  id: "github",
  name: "GitHub REST v3",
  description: "Inspect repositories, read files, manage issues/PRs, and dispatch GitHub Actions workflows.",
  connectorIds: ["github"],
  tools: [
    listReposTool,
    getFileTool,
    listIssuesTool,
    createIssueTool,
    createPullRequestTool,
    triggerWorkflowTool,
  ],
  verifyConnection: async (ctx) => {
    const token = resolveGitHubToken(ctx);
    if (!token) {
      return { ok: false, pluginId: "github", detail: "Missing GitHub Personal Access Token." };
    }
    const safeBase = await resolveSafeGitHubBase(undefined, undefined, ctx.config);
    const res = await ctx.fetchImpl(`${safeBase}/user`, {
      headers: buildGitHubHeaders(token),
      signal: ctx.signal,
    });
    const user = (await res.json().catch(() => ({}))) as { login?: string; message?: string };
    if (!res.ok) {
      return {
        ok: false,
        pluginId: "github",
        detail: redactSecrets(user.message || `GitHub token verification failed (HTTP ${res.status}).`),
      };
    }
    return {
      ok: true,
      pluginId: "github",
      detail: `Verified GitHub account ${user.login ? `@${user.login}` : "connected"}`,
      accountLabel: user.login ? `@${user.login}` : "GitHub",
    };
  },
};
