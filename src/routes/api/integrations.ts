import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { createFileRoute } from "@tanstack/react-router";
import { isAppId, isDatadogSite, serviceTags, TYC_PROJECT } from "@/lib/integrations";
import { UnauthorizedError } from "@/lib/auth/verify.server";
import { requireApiUser } from "@/modules/security/auth-session.server";

type Payload = {
  action?: string;
  url?: string;
  token?: string;
  site?: string;
  apiKey?: string;
  appKey?: string;
  service?: string;
  env?: string;
  apps?: unknown;
};

function clip(value: unknown, max: number) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function blockedIp(ip: string) {
  const normalized = ip.toLowerCase().replace(/^::ffff:/, "");
  if (normalized === "::1" || normalized === "0.0.0.0") return true;
  if (normalized.startsWith("fe80:") || normalized.startsWith("fc") || normalized.startsWith("fd")) return true;
  if (normalized.includes(":")) return false;
  const parts = normalized.split(".").map((part) => Number(part));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return true;
  const [a, b] = parts;
  if (a === 10 || a === 127 || a === 0 || a >= 224) return true;
  if (a === 169 && b === 254) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

async function publicHttps(raw: string) {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("That endpoint is not a valid URL.");
  }
  if (url.protocol !== "https:" || url.username || url.password) {
    throw new Error("MCP servers have to be https, with no user or password in the URL.");
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal") || host.endsWith(".localhost")) {
    throw new Error("That host is not a public MCP server.");
  }
  if (isIP(host) && blockedIp(host)) throw new Error("That host is not a public MCP server.");
  const records = await lookup(host, { all: true, verbatim: true }).catch(() => []);
  if (!records.length || records.some((record) => blockedIp(record.address))) {
    throw new Error("That host is not a public MCP server.");
  }
  return url;
}

async function readSome(res: Response) {
  const reader = res.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let out = "";
  const deadline = Date.now() + 4000;
  while (out.length < 2000 && Date.now() < deadline) {
    const next = await reader.read();
    if (next.done) break;
    out += decoder.decode(next.value, { stream: true });
  }
  await reader.cancel().catch(() => undefined);
  return out;
}

async function probeMcp(url: URL, token: string) {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(url, {
    method: "POST",
    redirect: "manual",
    signal: AbortSignal.timeout(8000),
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "tyc-ai", version: "1.0.0" },
      },
    }),
  });
  if (res.status >= 300 && res.status < 400) {
    return { ok: false as const, error: "The server redirected. TYC will not follow that." };
  }
  if (res.status === 401 || res.status === 403) {
    return { ok: false as const, error: "The server refused the token." };
  }
  const body = await readSome(res);
  if (!res.ok) {
    return { ok: false as const, error: `The server replied ${res.status}.` };
  }
  const name = body.match(/"serverInfo"\s*:\s*\{[^}]*"name"\s*:\s*"([^"\\]{1,60})"/)?.[1];
  const rpcError = body.match(/"message"\s*:\s*"([^"\\]{1,120})"/)?.[1];
  if (body.includes('"error"') && !body.includes('"result"')) {
    return { ok: false as const, error: rpcError || "The server rejected initialize." };
  }
  return { ok: true as const, detail: name ? `Reached ${name}.` : "The server accepted initialize." };
}

async function attachDatadog(input: {
  site: string;
  apiKey: string;
  appKey: string;
  service: string;
  env: string;
  apps: string[];
}) {
  const base = `https://api.${input.site}`;
  const validated = await fetch(`${base}/api/v1/validate`, {
    headers: { "DD-API-KEY": input.apiKey },
    signal: AbortSignal.timeout(8000),
  });
  if (validated.status === 403) return { ok: false as const, error: "Datadog rejected that API key." };
  if (!validated.ok) return { ok: false as const, error: `Datadog replied ${validated.status}.` };

  if (!input.appKey) {
    return {
      ok: true as const,
      eventPosted: false,
      detail: "API key is valid. Add an application key to push the TYC AI project into Datadog.",
    };
  }

  const tags = serviceTags(input.env, input.service, input.apps);
  const event = await fetch(`${base}/api/v1/events`, {
    method: "POST",
    signal: AbortSignal.timeout(8000),
    headers: {
      "content-type": "application/json",
      "DD-API-KEY": input.apiKey,
      "DD-APPLICATION-KEY": input.appKey,
    },
    body: JSON.stringify({
      title: `${TYC_PROJECT} attached`,
      text: `Project ${TYC_PROJECT} is attached. Linked apps: ${input.apps.length ? input.apps.join(", ") : "none yet"}.`,
      tags,
      alert_type: "info",
      source_type_name: "tyc",
    }),
  });
  if (event.status === 403) {
    return {
      ok: true as const,
      eventPosted: false,
      detail: "API key is valid. The application key cannot write events.",
    };
  }
  if (!event.ok) {
    return {
      ok: true as const,
      eventPosted: false,
      detail: `API key is valid. Datadog did not take the project event (${event.status}).`,
    };
  }
  return {
    ok: true as const,
    eventPosted: true,
    detail: `Attached. ${TYC_PROJECT} is reporting ${input.apps.length} linked app${input.apps.length === 1 ? "" : "s"}.`,
  };
}

export const Route = createFileRoute("/api/integrations")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          await requireApiUser(request);
        } catch (err) {
          if (err instanceof UnauthorizedError) {
            return Response.json({ error: "Sign in required to probe external integrations." }, { status: 401 });
          }
          throw err;
        }
        let body: Payload;
        try {
          body = (await request.json()) as Payload;
        } catch {
          return Response.json({ error: "Invalid request." }, { status: 400 });
        }

        try {
          if (body.action === "mcp") {
            const url = await publicHttps(clip(body.url, 300));
            const result = await probeMcp(url, clip(body.token, 500));
            return Response.json(result, { status: result.ok ? 200 : 400 });
          }

          if (body.action === "datadog") {
            const site = clip(body.site, 40);
            const apiKey = clip(body.apiKey, 200);
            if (!isDatadogSite(site)) return Response.json({ error: "Pick a Datadog site." }, { status: 400 });
            if (apiKey.length < 8) return Response.json({ error: "Add the Datadog API key." }, { status: 400 });
            const apps = Array.isArray(body.apps)
              ? body.apps.filter((id): id is string => typeof id === "string" && isAppId(id)).slice(0, 20)
              : [];
            const result = await attachDatadog({
              site,
              apiKey,
              appKey: clip(body.appKey, 200),
              service: clip(body.service, 40) || "tyc-ai",
              env: clip(body.env, 40) || "production",
              apps,
            });
            return Response.json(result, { status: result.ok ? 200 : 400 });
          }

          return Response.json({ error: "Unknown action." }, { status: 400 });
        } catch (err) {
          const message = err instanceof Error ? err.message : "That connection failed.";
          const safe = message.includes("timeout") || message.includes("aborted") ? "The connection timed out." : message;
          return Response.json({ error: safe.slice(0, 180) }, { status: 400 });
        }
      },
    },
  },
});
