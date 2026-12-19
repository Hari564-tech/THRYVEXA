import { redactSecrets } from "../../security/redact.ts";
import { collectDeployableFiles, type ProviderDeployResult } from "./vercel.server.ts";

export interface NetlifyDeployOptions {
  workspaceRoot: string;
  siteId: string;
  environment: "preview" | "production";
  token: string;
  apiBaseUrl?: string;
  fetchImpl?: typeof fetch;
}

export async function deployToNetlify(options: NetlifyDeployOptions): Promise<ProviderDeployResult> {
  const fetchFn = options.fetchImpl ?? fetch;
  const baseUrl = (options.apiBaseUrl ?? "https://api.netlify.com").replace(/\/+$/, "");
  const logs: string[] = [];

  if (!options.token.trim() || !options.siteId.trim()) {
    return {
      ok: false,
      externalId: null,
      deploymentUrl: null,
      logs: ["Netlify deployment aborted: missing API token or site ID."],
      error: "Netlify token and siteId are required.",
    };
  }

  const files = collectDeployableFiles(options.workspaceRoot);
  const digestMap: Record<string, string> = {};
  for (const file of files) {
    digestMap[`/${file.relativePath}`] = file.sha1;
  }
  logs.push(`[netlify] Hashed ${files.length} file(s) for site ${options.siteId}.`);

  try {
    const createRes = await fetchFn(
      `${baseUrl}/api/v1/sites/${encodeURIComponent(options.siteId.trim())}/deploys`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${options.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          files: digestMap,
          draft: options.environment !== "production",
        }),
      },
    );

    const deployData = (await createRes.json().catch(() => ({}))) as {
      id?: string;
      ssl_url?: string;
      url?: string;
      deploy_ssl_url?: string;
      required?: string[];
      message?: string;
    };

    if (!createRes.ok || !deployData.id) {
      const msg = redactSecrets(deployData.message || `Netlify create deploy failed (HTTP ${createRes.status}).`);
      logs.push(`[netlify] Error: ${msg}`);
      return { ok: false, externalId: null, deploymentUrl: null, logs, error: msg };
    }

    const requiredSet = Array.isArray(deployData.required) ? new Set(deployData.required) : null;
    const filesToUpload = requiredSet
      ? files.filter((f) => requiredSet.has(f.sha1))
      : files;

    for (const file of filesToUpload) {
      const encodedPath = file.relativePath
        .split("/")
        .map((seg) => encodeURIComponent(seg))
        .join("/");
      const putRes = await fetchFn(
        `${baseUrl}/api/v1/deploys/${encodeURIComponent(deployData.id)}/files/${encodedPath}`,
        {
          method: "PUT",
          headers: {
            Authorization: `Bearer ${options.token}`,
            "Content-Type": "application/octet-stream",
          },
          body: new Uint8Array(file.content),
        },
      );
      if (!putRes.ok) {
        const errText = redactSecrets(await putRes.text().catch(() => ""));
        throw new Error(`Netlify file upload failed for ${file.relativePath} (HTTP ${putRes.status}): ${errText}`);
      }
    }

    const deploymentUrl = deployData.deploy_ssl_url || deployData.ssl_url || deployData.url || null;
    logs.push(`[netlify] Uploaded ${filesToUpload.length} required file(s). Deploy ${deployData.id} ready at ${deploymentUrl ?? "pending"}.`);

    return {
      ok: true,
      externalId: deployData.id,
      deploymentUrl,
      logs,
    };
  } catch (err) {
    const msg = redactSecrets(err instanceof Error ? err.message : "Netlify deployment failed.");
    logs.push(`[netlify] Failure: ${msg}`);
    return { ok: false, externalId: null, deploymentUrl: null, logs, error: msg };
  }
}
