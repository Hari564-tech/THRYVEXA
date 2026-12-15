import { createFileRoute } from "@tanstack/react-router";
import { UnauthorizedError } from "@/lib/auth/verify.server";
import { getSql } from "@/lib/db";
import { listMcpTools, McpSecurityError } from "@/modules/integrations/mcp-client.server";
import { listMcpServers } from "@/modules/integrations/mcp-store.server";
import { ensureProjectUserProfile } from "@/modules/projects/projects.server";
import { requireApiUser } from "@/modules/security/auth-session.server";
import { redactSecrets } from "@/modules/security/redact";

const DATADOG_SITE_SET = new Set([
  "datadoghq.com",
  "us3.datadoghq.com",
  "us5.datadoghq.com",
  "datadoghq.eu",
  "ap1.datadoghq.com",
  "ap2.datadoghq.com",
]);

const ALLOWED_APP_IDS = new Set([
  "github",
  "slack",
  "notion",
  "linear",
  "gmail",
  "calendar",
  "drive",
  "figma",
  "sentry",
  "vercel",
  "stripe",
  "discord",
]);

type Payload = {
  action?: string;
  transport?: "stdio" | "sse" | "streamable_http";
  url?: string;
  token?: string;
  allowLocalhost?: boolean;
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

function buildServiceTags(env: string, service: string, apps: string[]) {
  const clean = (value: string) =>
    value
      .toLowerCase()
      .replace(/[^a-z0-9_.:-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "thryvexa";
  return [
    "project:thryvexa",
    `service:${clean(service)}`,
    `env:${clean(env)}`,
    ...apps.map((app) => `app:${app}`),
  ];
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
      detail: "API key is valid. Add an application key to push the THRYVEXA project into Datadog.",
    };
  }

  const tags = buildServiceTags(input.env, input.service, input.apps);
  const event = await fetch(`${base}/api/v1/events`, {
    method: "POST",
    signal: AbortSignal.timeout(8000),
    headers: {
      "content-type": "application/json",
      "DD-API-KEY": input.apiKey,
      "DD-APPLICATION-KEY": input.appKey,
    },
    body: JSON.stringify({
      title: "THRYVEXA attached",
      text: `Project THRYVEXA is attached. Linked apps: ${input.apps.length ? input.apps.join(", ") : "none yet"}.`,
      tags,
      alert_type: "info",
      source_type_name: "thryvexa",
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
    detail: `Attached. THRYVEXA is reporting ${input.apps.length} linked app${input.apps.length === 1 ? "" : "s"}.`,
  };
}

export const Route = createFileRoute("/api/integrations")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        let user;
        try {
          user = await requireApiUser(request);
        } catch (err) {
          if (err instanceof UnauthorizedError) {
            return Response.json({ ok: false, error: "Sign in required." }, { status: 401 });
          }
          throw err;
        }
        const sql = await getSql();
        await ensureProjectUserProfile(sql, user);
        const servers = await listMcpServers(user.id, sql);
        return Response.json({ ok: true, servers });
      },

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
            const url = clip(body.url, 360);
            const result = await listMcpTools({
              transport: body.transport ?? "streamable_http",
              url,
              token: clip(body.token, 500) || undefined,
              allowLocalhost: Boolean(body.allowLocalhost),
            });
            if (!result.ok) {
              return Response.json({ ok: false, error: result.error || "MCP probe failed." }, { status: 400 });
            }
            return Response.json({
              ok: true,
              detail: result.serverName
                ? `Reached ${result.serverName} (${result.tools.length} tools).`
                : `Connected (${result.tools.length} tools).`,
              tools: result.tools,
            });
          }

          if (body.action === "datadog") {
            const site = clip(body.site, 40);
            const apiKey = clip(body.apiKey, 200);
            if (!DATADOG_SITE_SET.has(site)) {
              return Response.json({ error: "Pick a Datadog site." }, { status: 400 });
            }
            if (apiKey.length < 8) return Response.json({ error: "Add the Datadog API key." }, { status: 400 });
            const apps = Array.isArray(body.apps)
              ? body.apps.filter((id): id is string => typeof id === "string" && ALLOWED_APP_IDS.has(id)).slice(0, 20)
              : [];
            const result = await attachDatadog({
              site,
              apiKey,
              appKey: clip(body.appKey, 200),
              service: clip(body.service, 40) || "thryvexa",
              env: clip(body.env, 40) || "production",
              apps,
            });
            return Response.json(result, { status: result.ok ? 200 : 400 });
          }

          return Response.json({ error: "Unknown action." }, { status: 400 });
        } catch (err) {
          if (err instanceof McpSecurityError) {
            return Response.json({ ok: false, error: err.message }, { status: 403 });
          }
          const message = err instanceof Error ? err.message : "That connection failed.";
          const safe = message.includes("timeout") || message.includes("aborted") ? "The connection timed out." : message;
          return Response.json({ error: redactSecrets(safe).slice(0, 180) }, { status: 400 });
        }
      },
    },
  },
});
