import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { createLocalGitCommit, pushBranchWithApproval } from "../../git/git.server.ts";
import { resolveSafeWorkspacePath } from "../../security/path-guard.ts";
import { redactSecrets } from "../../security/redact.ts";
import type { ProviderDeployResult } from "./vercel.server.ts";

export interface GitHubDeployOptions {
  workspaceRoot: string;
  owner: string;
  repo: string;
  branch?: string;
  workflowId?: string;
  token?: string;
  environment: "preview" | "production";
  pushChanges?: boolean;
  approved?: boolean;
  apiBaseUrl?: string;
  fetchImpl?: typeof fetch;
}

export interface GitHubDeployResult extends ProviderDeployResult {
  workflowPath: string;
  runs: Array<{
    id: number;
    name: string;
    status: string;
    conclusion: string | null;
    htmlUrl: string;
  }>;
}

export function generateGitHubDeployWorkflow(branch = "main"): string {
  const cleanBranch = branch.replace(/[^a-zA-Z0-9._/-]/g, "") || "main";
  return `name: THRYVEXA CI & Deploy

on:
  push:
    branches: ["${cleanBranch}"]
  pull_request:
    branches: ["${cleanBranch}"]
  workflow_dispatch:

permissions:
  contents: read

jobs:
  verify-and-build:
    runs-on: ubuntu-latest
    steps:
      - name: Checkout repository
        uses: actions/checkout@v4
      - name: Setup Node.js 22
        uses: actions/setup-node@v4
        with:
          node-version: "22"
          cache: "npm"
      - name: Install dependencies
        run: npm ci --ignore-scripts
      - name: Typecheck
        run: npm run typecheck
      - name: Build
        run: npm run build
      - name: Test
        run: npm test
`;
}

export async function deployToGitHub(options: GitHubDeployOptions): Promise<GitHubDeployResult> {
  const fetchFn = options.fetchImpl ?? fetch;
  const baseUrl = (options.apiBaseUrl ?? "https://api.github.com").replace(/\/+$/, "");
  const logs: string[] = [];
  const workflowRel = ".github/workflows/thryvexa-deploy.yml";

  const safeWorkflow = resolveSafeWorkspacePath(options.workspaceRoot, workflowRel);
  mkdirSync(dirname(safeWorkflow.absolutePath), { recursive: true });
  writeFileSync(
    safeWorkflow.absolutePath,
    generateGitHubDeployWorkflow(options.branch || "main"),
    "utf8",
  );
  logs.push(`[github] Generated ${workflowRel}.`);

  let commitSha: string | null = null;
  if (options.pushChanges) {
    const commitRes = await createLocalGitCommit({
      workspaceRoot: options.workspaceRoot,
      message: "chore(ci): configure THRYVEXA deployment workflow",
      paths: [workflowRel],
    });
    commitSha = commitRes.commitSha ?? null;
    logs.push(`[github] Local commit: ${commitRes.output}`);

    const pushRes = await pushBranchWithApproval({
      workspaceRoot: options.workspaceRoot,
      approved: Boolean(options.approved),
    });
    logs.push(`[github] Push (${pushRes.branch}): ${pushRes.output}`);
    if (!pushRes.ok) {
      return {
        ok: false,
        externalId: null,
        deploymentUrl: null,
        commitSha,
        workflowPath: workflowRel,
        runs: [],
        logs,
        error: pushRes.output || "Git push failed.",
      };
    }
  }

  const owner = options.owner.trim();
  const repo = options.repo.trim();
  const runs: GitHubDeployResult["runs"] = [];
  let externalId: string | null = null;
  let deploymentUrl: string | null = null;

  if (owner && repo) {
    try {
      const headers: Record<string, string> = {
        Accept: "application/vnd.github+json",
        "User-Agent": "THRYVEXA-DeployEngine/1.0",
      };
      if (options.token?.trim()) {
        headers.Authorization = `Bearer ${options.token.trim()}`;
      }
      if (options.workflowId?.trim()) {
        const dispatchRes = await fetchFn(
          `${baseUrl}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/workflows/${encodeURIComponent(options.workflowId.trim())}/dispatches`,
          {
            method: "POST",
            headers: { ...headers, "Content-Type": "application/json" },
            body: JSON.stringify({
              ref: options.branch || "main",
              inputs: { environment: options.environment },
            }),
          },
        );
        if (dispatchRes.ok || dispatchRes.status === 204) {
          logs.push(`[github] Dispatched workflow ${options.workflowId.trim()} on ${owner}/${repo}@${options.branch || "main"}.`);
        } else {
          const errText = redactSecrets(await dispatchRes.text().catch(() => ""));
          logs.push(`[github] Warning: workflow dispatch returned HTTP ${dispatchRes.status}: ${errText.slice(0, 180)}`);
        }
      }
      const res = await fetchFn(
        `${baseUrl}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/runs?per_page=5`,
        { method: "GET", headers },
      );
      if (res.ok) {
        const data = (await res.json().catch(() => ({}))) as {
          workflow_runs?: Array<{
            id: number;
            name?: string;
            status?: string;
            conclusion?: string | null;
            html_url?: string;
          }>;
        };
        for (const r of data.workflow_runs ?? []) {
          runs.push({
            id: r.id,
            name: r.name ?? "workflow",
            status: r.status ?? "unknown",
            conclusion: r.conclusion ?? null,
            htmlUrl: r.html_url ?? "",
          });
        }
        if (runs[0]) {
          externalId = String(runs[0].id);
          deploymentUrl = runs[0].htmlUrl || null;
        }
        logs.push(`[github] Queried GitHub Actions /actions/runs: ${runs.length} run(s) found.`);
      } else {
        const errText = redactSecrets(await res.text().catch(() => ""));
        logs.push(`[github] Warning: /actions/runs returned HTTP ${res.status}: ${errText.slice(0, 180)}`);
      }
    } catch (err) {
      logs.push(
        `[github] Warning: failed querying GitHub Actions runs: ${redactSecrets(err instanceof Error ? err.message : "network error")}`,
      );
    }
  }

  return {
    ok: true,
    externalId,
    deploymentUrl,
    commitSha,
    workflowPath: workflowRel,
    runs,
    logs,
  };
}
