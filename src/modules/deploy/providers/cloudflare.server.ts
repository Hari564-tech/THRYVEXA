import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { redactSecrets } from "../../security/redact.ts";
import { collectDeployableFiles, type ProviderDeployResult } from "./vercel.server.ts";

const execFileAsync = promisify(execFile);

export interface CloudflareDeployOptions {
  workspaceRoot: string;
  projectName: string;
  accountId: string;
  token: string;
  environment: "preview" | "production";
  branch?: string;
  apiBaseUrl?: string;
  useWranglerCli?: boolean;
  fetchImpl?: typeof fetch;
}

export async function deployToCloudflare(options: CloudflareDeployOptions): Promise<ProviderDeployResult> {
  const fetchFn = options.fetchImpl ?? fetch;
  const baseUrl = (options.apiBaseUrl ?? "https://api.cloudflare.com").replace(/\/+$/, "");
  const logs: string[] = [];

  if (!options.token.trim()) {
    return {
      ok: false,
      externalId: null,
      deploymentUrl: null,
      logs: ["Cloudflare Pages deployment aborted: missing Cloudflare API token."],
      error: "Cloudflare API token is required.",
    };
  }

  if (options.useWranglerCli && !options.apiBaseUrl) {
    const outDir = ".vercel/output/static";
    const safeProject = options.projectName.replace(/[^a-zA-Z0-9_-]/g, "-");
    try {
      const res = await execFileAsync(
        "npx",
        [
          "wrangler",
          "pages",
          "deploy",
          outDir,
          `--project-name=${safeProject}`,
          `--branch=${options.environment === "production" ? "main" : options.branch || "preview"}`,
        ],
        {
          cwd: options.workspaceRoot,
          env: {
            ...process.env,
            CLOUDFLARE_API_TOKEN: options.token,
            CLOUDFLARE_ACCOUNT_ID: options.accountId,
          },
          timeout: 90_000,
          windowsHide: true,
        },
      );
      const output = redactSecrets(`${res.stdout}\n${res.stderr}`);
      const urlMatch = output.match(/https:\/\/[^\s]+\.pages\.dev[^\s]*/);
      logs.push(...output.split(/\r?\n/).filter(Boolean));
      return {
        ok: true,
        externalId: null,
        deploymentUrl: urlMatch?.[0] ?? null,
        logs,
      };
    } catch (err) {
      const msg = redactSecrets(err instanceof Error ? err.message : "wrangler execution failed.");
      logs.push(`[cloudflare] Wrangler CLI error: ${msg}`);
      return { ok: false, externalId: null, deploymentUrl: null, logs, error: msg };
    }
  }

  if (!options.accountId.trim()) {
    return {
      ok: false,
      externalId: null,
      deploymentUrl: null,
      logs: ["Cloudflare Pages Direct Upload aborted: missing Cloudflare account ID."],
      error: "Cloudflare accountId is required.",
    };
  }

  const files = collectDeployableFiles(options.workspaceRoot, {
    preferBuildDirs: [".vercel/output/static", "dist"],
  });
  const manifest: Record<string, string> = {};
  const form = new FormData();

  for (const file of files) {
    const hashKey = file.sha256.slice(0, 32);
    manifest[`/${file.relativePath}`] = hashKey;
    form.append(hashKey, new Blob([new Uint8Array(file.content)]), file.relativePath);
  }
  form.append("manifest", JSON.stringify(manifest));
  form.append("branch", options.environment === "production" ? "main" : options.branch || "preview");

  logs.push(`[cloudflare] Preparing Direct Upload (${files.length} asset(s)) for ${options.projectName}.`);

  try {
    const res = await fetchFn(
      `${baseUrl}/client/v4/accounts/${encodeURIComponent(options.accountId.trim())}/pages/projects/${encodeURIComponent(options.projectName.trim())}/deployments`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${options.token}`,
        },
        body: form,
      },
    );

    const data = (await res.json().catch(() => ({}))) as {
      success?: boolean;
      result?: { id?: string; url?: string };
      errors?: Array<{ message?: string }>;
    };

    if (!res.ok || data.success === false) {
      const msg = redactSecrets(
        data.errors?.[0]?.message || `Cloudflare Pages deployment failed (HTTP ${res.status}).`,
      );
      logs.push(`[cloudflare] Error: ${msg}`);
      return { ok: false, externalId: null, deploymentUrl: null, logs, error: msg };
    }

    const deploymentUrl = data.result?.url ?? null;
    logs.push(`[cloudflare] Deployment ${data.result?.id ?? "created"} live at ${deploymentUrl ?? "pending"}.`);
    return {
      ok: true,
      externalId: data.result?.id ?? null,
      deploymentUrl,
      logs,
    };
  } catch (err) {
    const msg = redactSecrets(err instanceof Error ? err.message : "Cloudflare deployment failed.");
    logs.push(`[cloudflare] Failure: ${msg}`);
    return { ok: false, externalId: null, deploymentUrl: null, logs, error: msg };
  }
}
