import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { isProtectedWorkspacePath } from "../../security/path-guard.ts";
import { redactSecrets } from "../../security/redact.ts";

export interface CollectedDeployFile {
  relativePath: string;
  absPath: string;
  size: number;
  sha1: string;
  sha256: string;
  content: Buffer;
}

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  ".nexus-data",
  "dist-electron",
  "dist-electron-main",
  ".tanstack",
  ".cache",
  "screenshots",
]);

export function collectDeployableFiles(
  workspaceRoot: string,
  options?: { maxFiles?: number; maxTotalBytes?: number; preferBuildDirs?: string[] },
): CollectedDeployFile[] {
  const maxFiles = options?.maxFiles ?? 400;
  const maxTotalBytes = options?.maxTotalBytes ?? 25 * 1024 * 1024;
  let rootToScan = workspaceRoot;

  if (options?.preferBuildDirs?.length) {
    for (const relDir of options.preferBuildDirs) {
      const candidate = join(workspaceRoot, relDir);
      if (existsSync(candidate) && statSync(candidate).isDirectory()) {
        rootToScan = candidate;
        break;
      }
    }
  }

  const out: CollectedDeployFile[] = [];
  let totalBytes = 0;

  function walk(dir: string): void {
    if (out.length >= maxFiles || totalBytes >= maxTotalBytes) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (out.length >= maxFiles || totalBytes >= maxTotalBytes) break;
      const full = join(dir, entry.name);
      const relFromWorkspace = relative(workspaceRoot, full).replace(/\\/g, "/");
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name) || isProtectedWorkspacePath(relFromWorkspace).protected) {
          continue;
        }
        walk(full);
      } else if (entry.isFile()) {
        if (isProtectedWorkspacePath(relFromWorkspace).protected) continue;
        const st = statSync(full);
        if (st.size > 5 * 1024 * 1024 || totalBytes + st.size > maxTotalBytes) continue;
        const buf = readFileSync(full);
        const relOut = relative(rootToScan, full).replace(/\\/g, "/");
        out.push({
          relativePath: relOut,
          absPath: full,
          size: buf.byteLength,
          sha1: createHash("sha1").update(buf).digest("hex"),
          sha256: createHash("sha256").update(buf).digest("hex"),
          content: buf,
        });
        totalBytes += buf.byteLength;
      }
    }
  }

  walk(rootToScan);
  return out;
}

export interface VercelDeployOptions {
  workspaceRoot: string;
  projectName: string;
  projectId?: string;
  environment: "preview" | "production";
  token: string;
  teamId?: string;
  envVars?: Record<string, string>;
  apiBaseUrl?: string;
  fetchImpl?: typeof fetch;
}

export interface ProviderDeployResult {
  ok: boolean;
  externalId: string | null;
  deploymentUrl: string | null;
  commitSha?: string | null;
  logs: string[];
  error?: string;
}

export async function deployToVercel(options: VercelDeployOptions): Promise<ProviderDeployResult> {
  const fetchFn = options.fetchImpl ?? fetch;
  const baseUrl = (options.apiBaseUrl ?? "https://api.vercel.com").replace(/\/+$/, "");
  const logs: string[] = [];

  if (!options.token.trim()) {
    return {
      ok: false,
      externalId: null,
      deploymentUrl: null,
      logs: ["Vercel deployment aborted: missing Vercel API token."],
      error: "Vercel API token is required.",
    };
  }

  const teamQuery = options.teamId?.trim()
    ? `?teamId=${encodeURIComponent(options.teamId.trim())}`
    : "";

  const files = collectDeployableFiles(options.workspaceRoot);
  logs.push(`[vercel] Collected ${files.length} workspace file(s) for ${options.projectName} (${options.environment}).`);

  try {
    // Sync environment variables if provided
    const envEntries = Object.entries(options.envVars ?? {}).filter(([k]) => Boolean(k.trim()));
    if (envEntries.length > 0) {
      const projectRef = encodeURIComponent((options.projectId || options.projectName).trim());
      const envPayload = envEntries.map(([key, value]) => ({
        key,
        value,
        type: "encrypted",
        target: [options.environment],
      }));
      const envRes = await fetchFn(`${baseUrl}/v10/projects/${projectRef}/env${teamQuery}`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${options.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(envPayload),
      });
      if (!envRes.ok) {
        const errBody = redactSecrets(await envRes.text().catch(() => ""));
        logs.push(`[vercel] Warning: env sync returned HTTP ${envRes.status}: ${errBody.slice(0, 200)}`);
      } else {
        logs.push(`[vercel] Synced ${envEntries.length} encrypted env var(s) (${envEntries.map(([k]) => k).join(", ")}).`);
      }
    }

    // Upload files by SHA-1 digest
    for (const file of files) {
      const uploadRes = await fetchFn(`${baseUrl}/v2/files${teamQuery}`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${options.token}`,
          "x-vercel-digest": file.sha1,
          "Content-Length": String(file.size),
          "Content-Type": "application/octet-stream",
        },
        body: new Uint8Array(file.content),
      });
      if (!uploadRes.ok && uploadRes.status !== 409) {
        const errText = redactSecrets(await uploadRes.text().catch(() => ""));
        throw new Error(`Vercel file upload failed for ${file.relativePath} (${uploadRes.status}): ${errText}`);
      }
    }
    logs.push(`[vercel] Uploaded ${files.length} file blob(s) to /v2/files.`);

    // Create deployment
    const createRes = await fetchFn(`${baseUrl}/v13/deployments${teamQuery}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${options.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: options.projectName,
        ...(options.projectId ? { project: options.projectId } : {}),
        target: options.environment === "production" ? "production" : undefined,
        files: files.map((f) => ({
          file: f.relativePath,
          sha: f.sha1,
          size: f.size,
        })),
      }),
    });

    const data = (await createRes.json().catch(() => ({}))) as {
      id?: string;
      url?: string;
      readyState?: string;
      error?: { message?: string };
    };

    if (!createRes.ok) {
      const msg = redactSecrets(data.error?.message || `Vercel deployment creation failed (HTTP ${createRes.status}).`);
      logs.push(`[vercel] Error: ${msg}`);
      return { ok: false, externalId: null, deploymentUrl: null, logs, error: msg };
    }

    const rawUrl = data.url?.trim() || "";
    const deploymentUrl = rawUrl
      ? rawUrl.startsWith("http://") || rawUrl.startsWith("https://")
        ? rawUrl
        : `https://${rawUrl}`
      : null;

    logs.push(`[vercel] Deployment created (id=${data.id ?? "unknown"}, state=${data.readyState ?? "INITIALIZING"}, url=${deploymentUrl ?? "pending"}).`);
    return {
      ok: true,
      externalId: data.id ?? null,
      deploymentUrl,
      logs,
    };
  } catch (err) {
    const msg = redactSecrets(err instanceof Error ? err.message : "Vercel deployment failed.");
    logs.push(`[vercel] Failure: ${msg}`);
    return { ok: false, externalId: null, deploymentUrl: null, logs, error: msg };
  }
}
