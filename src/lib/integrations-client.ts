import type { AppId, DatadogSite } from "./integrations";

type ProbeResult = { ok: true; detail: string };
type AttachResult = { ok: true; eventPosted: boolean; detail: string };

async function post(body: Record<string, unknown>) {
  const res = await fetch("/api/integrations", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    error?: string;
    detail?: string;
    eventPosted?: boolean;
  };
  if (!res.ok || data.ok === false) {
    throw new Error(data.error || data.detail || "That connection failed.");
  }
  return data;
}

export async function probeMcp(url: string, token: string): Promise<ProbeResult> {
  const data = await post({ action: "mcp", url, token });
  return { ok: true, detail: data.detail || "The server accepted initialize." };
}

export async function attachDatadogProject(input: {
  site: DatadogSite;
  apiKey: string;
  appKey: string;
  service: string;
  env: string;
  apps: AppId[];
}): Promise<AttachResult> {
  const data = await post({ action: "datadog", ...input });
  return {
    ok: true,
    eventPosted: Boolean(data.eventPosted),
    detail: data.detail || "TYC AI is attached.",
  };
}
