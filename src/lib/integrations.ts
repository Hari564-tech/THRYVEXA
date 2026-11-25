export const TYC_PROJECT = "TYC AI";

export const DATADOG_SITES = [
  { id: "datadoghq.com", label: "US1" },
  { id: "us3.datadoghq.com", label: "US3" },
  { id: "us5.datadoghq.com", label: "US5" },
  { id: "datadoghq.eu", label: "EU" },
  { id: "ap1.datadoghq.com", label: "AP1" },
  { id: "ap2.datadoghq.com", label: "AP2" },
] as const;

export type DatadogSite = (typeof DATADOG_SITES)[number]["id"];

export const APP_CATALOG = [
  { id: "github", name: "GitHub", detail: "Repos, pull requests, and reviews" },
  { id: "slack", name: "Slack", detail: "Channels the crew can post into" },
  { id: "notion", name: "Notion", detail: "Docs and the knowledge base" },
  { id: "linear", name: "Linear", detail: "Issues the bots can file" },
  { id: "gmail", name: "Gmail", detail: "Threads a founder already has" },
  { id: "calendar", name: "Calendar", detail: "The week the plan has to fit" },
  { id: "drive", name: "Drive", detail: "Files shared into the workspace" },
  { id: "figma", name: "Figma", detail: "Frames Muse and Forge can read" },
  { id: "sentry", name: "Sentry", detail: "Errors Sentinel should see" },
  { id: "vercel", name: "Vercel", detail: "Deploys Forge ships" },
  { id: "stripe", name: "Stripe", detail: "Billing Anvil can reason about" },
  { id: "discord", name: "Discord", detail: "Community the launch talks to" },
] as const;

export type AppId = (typeof APP_CATALOG)[number]["id"];

export type McpServer = {
  id: string;
  name: string;
  url: string;
  token: string;
  enabled: boolean;
  status: "idle" | "ok" | "error";
  detail: string;
  checkedAt: number | null;
};

export type DatadogLink = {
  site: DatadogSite;
  apiKey: string;
  appKey: string;
  service: string;
  env: string;
  attached: boolean;
  eventPosted: boolean;
  detail: string;
  checkedAt: number | null;
};

export function isDatadogSite(value: string): value is DatadogSite {
  return DATADOG_SITES.some((site) => site.id === value);
}

export function isAppId(value: string): value is AppId {
  return APP_CATALOG.some((app) => app.id === value);
}

export function serviceTags(env: string, service: string, apps: string[]) {
  const clean = (value: string) =>
    value
      .toLowerCase()
      .replace(/[^a-z0-9_.:-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "tyc-ai";
  return [
    "project:tyc-ai",
    `service:${clean(service)}`,
    `env:${clean(env)}`,
    ...apps.map((app) => `app:${app}`),
  ];
}

export function describeWorkspace(input: {
  apps: readonly string[];
  servers: readonly { name: string; enabled: boolean; status: string }[];
  datadog: {
    attached: boolean;
    site: string;
    service: string;
    env: string;
    eventPosted: boolean;
  };
}) {
  const linked = APP_CATALOG.filter((app) => input.apps.includes(app.id)).map((app) => app.name);
  const mcp = input.servers
    .filter((server) => server.enabled)
    .map((server) => `${server.name} (${server.status})`);
  return [
    `Project ${TYC_PROJECT}.`,
    linked.length ? `Linked apps: ${linked.join(", ")}.` : "No apps are linked.",
    mcp.length ? `MCP servers: ${mcp.join(", ")}.` : "No MCP servers are enabled.",
    input.datadog.attached
      ? `Datadog is attached on ${input.datadog.site} as ${input.datadog.service} (${input.datadog.env})${input.datadog.eventPosted ? ", and the project event was posted" : ""}.`
      : "Datadog is not attached.",
  ].join(" ");
}
